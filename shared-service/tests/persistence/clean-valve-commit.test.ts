import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage, TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { preCleanPositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import type { PositionReservation } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { positionEffectDraft } from "../../src/application/tasks/primitives/position-effect-draft.js";
import { valveEffectDraft } from "../../src/application/tasks/primitives/valve-effect-draft.js";
import { preCleanValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import type { ValveReservation } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import type { SavedValveObservation } from "../../src/application/tasks/primitives/valve-transition-support.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createCleanPositionContext } from "../fixtures/clean-position.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { createWaterPositionObservation, waterPositionBinding as binding } from "../fixtures/water-position.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";
import { createWaterValveObservation } from "../fixtures/water-valve.js";

const segment = fixtureId(2800), reserveId = fixtureId(2803), settleId = fixtureId(2804);
const hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex");
function inputFor(lower: boolean): ActionContext {
  const input = createCleanPositionContext(lower ? CleanStage.Lower : CleanStage.IntakeValve), previous = input.task.value.snapshot;
  const { content_hash: _hash, ...content } = previous;
  const configured = { ...content, actions: { ...content.actions, pre_clean: { ...content.actions.pre_clean, intake_us: 700, valve_settle_ms: 650 } } };
  const task = { ...input.task, value: { ...input.task.value, snapshot: { ...configured, content_hash: hash(configured) } } };
  const fixed = ValidatedTaskDefinition.create(task), parent = task.value.progress;
  if (!fixed || parent?.action !== ActionType.Add || parent.completed || !parent.clean_progress) throw new Error("Pre-clean required.");
  const target = fixed.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: parent.clean_progress.waste_id });
  const at = (axis: typeof input.device.value.resources.Z, value: number) => {
    if (axis.position.knowledge !== StateCertainty.Known || axis.board_position.knowledge !== StateCertainty.Known) throw new Error("Known axis required.");
    return { ...axis, position: { ...axis.position, value }, board_position: { ...axis.board_position, value } };
  };
  const resources = input.device.value.resources, device = { ...input.device, value: { ...input.device.value,
    capabilities: { ...input.device.value.capabilities, VALVE: input.device.value.capabilities.X }, resources: { ...resources,
      X: at(resources.X, target.x_steps), Y: at(resources.Y, target.y_steps), Z: at(resources.Z, lower ? 0 : target.z_steps) } } };
  return { ...input, task: { ...task, value: { ...task.value, progress: { ...parent, dependency_versions: intakeDependencyVersions(device, []) } } }, device };
}
async function store(lower: boolean) {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec();
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    service_instance_id: binding.service_instance_id, segment_id: segment, enable_simulation_commits: true });
  const input = await seedWaterPosition(writer, inputFor(lower));
  const current = (now_ms = 2500) => {
    const task = writer.readTask(input.task.entity_id), device = writer.readDevice(input.device.entity_id);
    if (!task || !device) throw new Error("Current entities required."); return { task, device, now_ms };
  };
  return { files, codec, writer, input, current };
}
type Store = Awaited<ReturnType<typeof store>>;
function correlation(env: Store, reservation: ValveReservation | PositionReservation, pico_request_id: number) {
  return { task_id: env.input.task.entity_id, action_id: reservation.unit.next_progress.action_id, unit_id: reservation.unit.unit_id,
    operation_id: reservation.unit.operation_id, communication_generation: binding.communication_generation, pico_request_id };
}
async function evidence(env: Store, reservation: ValveReservation | PositionReservation, reserve_id: string,
  good: SavedValveObservation, pico_request_id: number, now_ms: number, registered = true): Promise<SavedValveObservation> {
  const trace = correlation(env, reservation, pico_request_id), snapshot = env.input.task.value.snapshot, unit = reservation.unit;
  const { event_id: _event, ...original } = good.fact, payload = { ...original, pico_request_id,
    evidence_id: fixtureId(2850 + pico_request_id), observed_at: new Date(now_ms).toISOString() };
  expect((await env.writer.recordFact({ event_type: JournalEventType.SendIntent, correlation: trace, payload: {
    operation_id: unit.operation_id, unit_id: unit.unit_id, command: unit.command, communication_generation: binding.communication_generation, pico_request_id,
    frame: canonicalJson(unit.command), resources: reservation.resources, member_effects: unit.member_effects, reservation_commit_ids: [reserve_id], target_operation_id: null,
    snapshot_refs: { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) } } })).status).toBe(WriteStatus.Durable);
  const { observation: _observation, ...identity } = payload;
  if (registered) expect((await env.writer.recordFact({ event_type: JournalEventType.ProtocolRegistered, correlation: trace,
    payload: { ...identity, fact_key: `${unit.operation_id}/registered`, evidence_id: fixtureId(2830 + pico_request_id) } })).status).toBe(WriteStatus.Durable);
  const saved = await env.writer.recordFact({ event_type: JournalEventType.DeviceObservation, correlation: trace, payload });
  if (saved.status !== WriteStatus.Durable) throw new Error("Durable terminal required.");
  return { receipt: saved.receipt, fact: { ...payload, event_id: saved.receipt.event_id } };
}
async function setup(lower = false) {
  const env = await store(lower);
  if (lower) {
    const position = preCleanPositionPolicy.createReservation({ ...env.input, ...env.current(1000) }), trace = correlation(env, position, 7);
    expect((await env.writer.commit(positionEffectDraft(position.reservation, fixtureId(2805), trace, 1000))).status).toBe(WriteStatus.Durable);
    const saved = await evidence(env, position, fixtureId(2805), createWaterPositionObservation(position), 7, 1500);
    const settled = position.settle(env.current(1500), binding, saved, fixtureId(2806));
    expect((await env.writer.commit(positionEffectDraft(settled, fixtureId(2806), trace, 1500))).status).toBe(WriteStatus.Durable);
    expect(env.current().device.value.platform_version).toBeNull();
  }
  const before = env.current(2000), reservation = preCleanValvePolicy.createReservation({ ...before, execution_identity: { unit_id: fixtureId(2801), operation_id: fixtureId(2802) } });
  const trace = correlation(env, reservation, 8), reserve = valveEffectDraft(reservation.reservation, reserveId, trace, 2000);
  return { ...env, before, reservation, trace, reserve };
}
type Scenario = Awaited<ReturnType<typeof setup>>;
function views(env: Store) { return [env.current().task, env.current().device, ...env.input.inventories.map(inventory => env.writer.readInventory(inventory.entity_id))]; }
async function reserved(lower = false) { const env = await setup(lower); expect((await env.writer.commit(env.reserve)).status).toBe(WriteStatus.Durable); return env; }
async function settlement(env: Scenario, registered = true) {
  const saved = await evidence(env, env.reservation, reserveId, createWaterValveObservation(env.reservation), 8, 2500, registered);
  const bound = { ...binding, operation_id: env.reservation.unit.operation_id, unit_id: env.reservation.unit.unit_id, pico_request_id: 8 };
  return valveEffectDraft(env.reservation.settle(env.current(), bound, saved, settleId), settleId, env.trace, 2500);
}
function replay(env: Store) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), segment);
  return source;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("清洗取液阀持久化状态提交", () => {
  it("实际下针成功后切阀，完整重放及重试保留清洗进度", async () => {
    const env = await reserved(true), draft = await settlement(env); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    const after = env.current(), progress = after.task.value.progress;
    expect(progress).toMatchObject({ action: ActionType.Add, stage: AddStage.PreClean, pending_unit_id: null,
      clean_progress: { stage: CleanStage.Aspirate, pending_unit_id: null, cycle_index: 0 } });
    expect(progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, [])); expect(after.task.value.inflight_unit).toBeNull();
    expect(after.device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known, valve: { valve_version: 4, output_us: { value: 700 } } });
    expect(after.device.value.liquid_path.syringe_contents).toEqual(env.input.device.value.liquid_path.syringe_contents);
    expect(after.task.value.budgets).toEqual(env.input.task.value.budgets);
    for (const inventory of env.input.inventories) expect(env.writer.readInventory(inventory.entity_id)).toEqual(inventory);
    const rebuilt = replay(env); expect(rebuilt.readTask(after.task.entity_id)).toEqual(after.task); expect(rebuilt.readDevice(after.device.entity_id)).toEqual(after.device);
    const bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
    const boundary = rebuilt.status().last_verified_boundary; if (!boundary) throw new Error("Boundary required.");
    const copy = SimulationJournalReplay.takeRecoveryState(rebuilt.finalizeForRecovery(), 2, boundary, fixtureId(2890));
    expect(copy.business.prepare(snapshotBusinessCommit(draft, true)).status).toBe(WriteStatus.AlreadyCommitted);
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 单元身份冲突时保留两实体", async phase => {
    const env = await setup(); let draft = env.reserve;
    if (phase === EffectCommitPhase.Settle) { expect((await env.writer.commit(env.reserve)).status).toBe(WriteStatus.Durable); draft = await settlement(env); }
    const forged = structuredClone(draft), before = views(env), bytes = Buffer.from(env.files.bytes);
    Reflect.set(forged.correlation, "unit_id", fixtureId(5999));
    expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    if (phase === EffectCommitPhase.Settle) {
      const source = replay(env), boundary = source.status().last_verified_boundary; if (!boundary) throw new Error("Boundary required.");
      const { event_type, correlation: trace, payload, ...fields } = forged;
      const encoded = env.codec.encode({ event_type, correlation: trace, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
        prev_record_hash: boundary.record_hash, event_id: fixtureId(2891), service_instance_id: binding.service_instance_id,
        segment_id: segment, recorded_at: "1970-01-01T00:00:03.000Z" });
      expect(() => source.consumeLine(encoded.bytes, segment)).toThrow();
      expect(source.status().last_verified_boundary).toEqual(boundary); expect(source.readTask(env.input.task.entity_id)).toEqual(before[0]);
    }
  });
  it("缺少登记时保留预留", async () => {
    const env = await reserved(), draft = await settlement(env, false), before = views(env), bytes = Buffer.from(env.files.bytes);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步成功后才同时发布", async phase => {
    const env = await setup(); let draft = env.reserve;
    if (phase === EffectCommitPhase.Settle) { expect((await env.writer.commit(env.reserve)).status).toBe(WriteStatus.Durable); draft = await settlement(env); }
    const before = views(env), entered = gate(), released = gate(); env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.commit(draft);
    try { await entered.promise; expect(views(env)).toEqual(before); } finally { released.release(); }
    expect((await pending).status).toBe(WriteStatus.Durable); expect(views(env).slice(0, 2)).toEqual(draft.changes.map(change => change.replacement));
    expect(views(env).slice(2)).toEqual(before.slice(2));
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留原状态", async phase => {
    const env = await setup(); let draft = env.reserve;
    if (phase === EffectCommitPhase.Settle) { expect((await env.writer.commit(env.reserve)).status).toBe(WriteStatus.Durable); draft = await settlement(env); }
    const before = views(env); env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
      message: "Injected clean valve sync failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
  });
  it("基值交接后仍可重算，副本发布保持源状态独立", async () => {
    const env = await reserved(), draft = await settlement(env), before = views(env), source = replay(env), boundary = source.status().last_verified_boundary;
    if (!boundary) throw new Error("Boundary required.");
    const copy = SimulationJournalReplay.takeRecoveryState(source.finalizeForRecovery(), 2, boundary, fixtureId(2892));
    const prepared = copy.business.prepare(snapshotBusinessCommit(draft, true)); expect(prepared.status).toBe(BusinessCommitPreparationStatus.Ready);
    if (prepared.status !== BusinessCommitPreparationStatus.Ready) throw new Error("Copied baseline required.");
    prepared.publish({ event_id: fixtureId(2893), record_seq: boundary.record_seq + 1, record_hash: "a".repeat(64), segment_id: fixtureId(2892), storage_epoch: 2 });
    expect(copy.business.readTask(env.input.task.entity_id)).toEqual(draft.changes[0].replacement);
    expect(source.readTask(env.input.task.entity_id)).toEqual(before[0]); expect(source.readDevice(env.input.device.entity_id)).toEqual(before[1]);
  });
  it("正式恢复保留清洗在途及未决影响，旧成功候选不能推进", async () => {
    const env = await reserved(), draft = await settlement(env), original = Buffer.from(env.files.bytes), source = replay(env).finalizeForRecovery(), files = new MemoryJournalFiles();
    const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
      storage_epoch: 2, service_instance_id: fixtureId(2894), segment_id: fixtureId(2895), enable_simulation_commits: true, recovery_source: source });
    expect((await writer.commitRecovery({ recovery_event_id: fixtureId(2896), commit_id: fixtureId(2897), operation_id: fixtureId(2898), now_ms: 3000 })).status).toBe(WriteStatus.Durable);
    expect(writer.readTask(env.input.task.entity_id)?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: env.trace.operation_id } });
    expect(writer.readDevice(env.input.device.entity_id)?.value.unresolved_effects).toContain(env.trace.operation_id);
    const before = [writer.readTask(env.input.task.entity_id), writer.readDevice(env.input.device.entity_id)], recovered = Buffer.from(files.bytes);
    expect((await writer.commit(draft)).status).toBe(WriteStatus.Rejected);
    expect([writer.readTask(env.input.task.entity_id), writer.readDevice(env.input.device.entity_id)]).toEqual(before); expect(files.bytes).toEqual(recovered); expect(env.files.bytes).toEqual(original);
  });
});
