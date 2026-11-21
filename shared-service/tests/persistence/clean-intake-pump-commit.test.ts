import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import type { SimulationIntakePumpDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { intakePumpEffectDraft } from "../../src/application/tasks/primitives/intake-pump-effect-draft.js";
import { preCleanIntakePumpPolicy } from "../../src/application/tasks/primitives/intake-pump-execution-policy.js";
import type { IntakePumpReservation } from "../../src/application/tasks/primitives/intake-pump-execution-policy.js";
import { valveEffectDraft } from "../../src/application/tasks/primitives/valve-effect-draft.js";
import { preCleanValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import type { ValveReservation } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import type { SavedPumpObservation } from "../../src/application/tasks/primitives/water-syringe-motion.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createCleanIntakeValveContext } from "../fixtures/clean-intake-pump.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";
import { createWaterPumpObservation, waterPumpBinding as binding } from "../fixtures/water-pump.js";
import { createWaterValveObservation, waterValveBinding } from "../fixtures/water-valve.js";

const segment = fixtureId(3100), reserveId = fixtureId(3110), settleId = fixtureId(3111);
const hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex");
async function store(fraction: boolean) {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec(), raw = createCleanIntakeValveContext();
  const stock = raw.inventories.find(value => value.value.source_id === raw.task.value.snapshot.bindings.syringe_clean);
  if (!stock) throw new Error("Clean inventory required.");
  if (fraction) { Reflect.set(stock.value, "remaining", { numerator: "15000001", denominator: "3" }); Reflect.set(stock.value, "reserved", { numerator: "1", denominator: "3" }); }
  const writer = new JournalWriter({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    service_instance_id: binding.service_instance_id, segment_id: segment, enable_simulation_commits: true });
  const input = await seedWaterPosition(writer, raw);
  const current = (now_ms = 4000) => {
    const task = writer.readTask(input.task.entity_id), device = writer.readDevice(input.device.entity_id), inventory = writer.readInventory(stock.entity_id);
    if (!task || !device || !inventory) throw new Error("Current entities required."); return { task, device, inventory, now_ms };
  };
  return { files, codec, writer, input, current };
}
type Store = Awaited<ReturnType<typeof store>>;
function trace(env: Store, reservation: IntakePumpReservation | ValveReservation, pico_request_id: number) {
  return { task_id: env.input.task.entity_id, action_id: reservation.unit.next_progress.action_id, unit_id: reservation.unit.unit_id,
    operation_id: reservation.unit.operation_id, communication_generation: binding.communication_generation, pico_request_id };
}
async function evidence(env: Store, reservation: IntakePumpReservation | ValveReservation, reserve_id: string,
  good: SavedPumpObservation, pico_request_id: number, now_ms: number, registered = true): Promise<SavedPumpObservation> {
  const correlation = trace(env, reservation, pico_request_id), unit = reservation.unit, snapshot = env.input.task.value.snapshot;
  const { event_id: _event, ...original } = good.fact, payload = { ...original, pico_request_id, evidence_id: fixtureId(3150 + pico_request_id), observed_at: new Date(now_ms).toISOString() };
  expect((await env.writer.recordFact({ event_type: JournalEventType.SendIntent, correlation, payload: {
    operation_id: unit.operation_id, unit_id: unit.unit_id, command: unit.command, communication_generation: binding.communication_generation, pico_request_id,
    frame: canonicalJson(unit.command), resources: reservation.resources, member_effects: unit.member_effects, reservation_commit_ids: [reserve_id], target_operation_id: null,
    snapshot_refs: { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) } } })).status).toBe(WriteStatus.Durable);
  const { observation: _observation, ...identity } = payload;
  if (registered) expect((await env.writer.recordFact({ event_type: JournalEventType.ProtocolRegistered, correlation,
    payload: { ...identity, fact_key: `${unit.operation_id}/registered`, evidence_id: fixtureId(3130 + pico_request_id) } })).status).toBe(WriteStatus.Durable);
  const saved = await env.writer.recordFact({ event_type: JournalEventType.DeviceObservation, correlation, payload });
  if (saved.status !== WriteStatus.Durable) throw new Error("Durable observation required."); return { receipt: saved.receipt, fact: { ...payload, event_id: saved.receipt.event_id } };
}
async function setup(fraction = false) {
  const env = await store(fraction), valve = preCleanValvePolicy.createReservation({ ...env.current(1000), execution_identity: { unit_id: waterValveBinding.unit_id, operation_id: waterValveBinding.operation_id } }), valveTrace = trace(env, valve, 7);
  expect((await env.writer.commit(valveEffectDraft(valve.reservation, fixtureId(3101), valveTrace, 1000))).status).toBe(WriteStatus.Durable);
  const saved = await evidence(env, valve, fixtureId(3101), createWaterValveObservation(valve), 7, 1500);
  const settled = valve.settle(env.current(1500), waterValveBinding, saved, fixtureId(3102));
  expect((await env.writer.commit(valveEffectDraft(settled, fixtureId(3102), valveTrace, 1500))).status).toBe(WriteStatus.Durable);
  const current = env.current(2000), reservation = preCleanIntakePumpPolicy.createReservation({ ...current, inventories: env.input.inventories,
    execution_identity: { unit_id: binding.unit_id, operation_id: binding.operation_id } });
  const correlation = trace(env, reservation, 8), reserve = intakePumpEffectDraft(reservation.reservation, reserveId, correlation, 2000);
  return { ...env, reservation, correlation, reserve };
}
type Scenario = Awaited<ReturnType<typeof setup>>;
function views(env: Store) { const current = env.current(); return [current.task, current.device, current.inventory]; }
async function reserved(fraction = false) { const env = await setup(fraction); expect((await env.writer.commit(env.reserve)).status).toBe(WriteStatus.Durable); return env; }
async function settlement(env: Scenario, registered = true) {
  const saved = await evidence(env, env.reservation, reserveId, createWaterPumpObservation(env.reservation), 8, 3500, registered);
  return intakePumpEffectDraft(env.reservation.settle(env.current(), binding, saved, settleId), settleId, env.correlation, 4000);
}
function replay(env: Store) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), segment);
  return source;
}
function clean(draft: SimulationIntakePumpDraft) {
  const progress = draft.changes[0].replacement.value.progress;
  if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required."); return progress.clean_progress;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("清洗取液泵三实体提交", () => {
  it("切阀成功后取液，精确库存及原截止时间可完整重放和重试", async () => {
    const env = await reserved(true), draft = await settlement(env); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    const after = env.current(); expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { delivered_steps: "0", pending_unit_id: null,
      clean_progress: { stage: CleanStage.Settle, pending_unit_id: null, deadline_at: "1970-01-01T00:00:04.500Z" } } });
    expect(after.device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known, skip_basis: null,
      syringe_contents: { value: { volume_nl: { numerator: "5000000", denominator: "1" }, source_id: fixtureId(43) } } });
    expect(after.inventory.value).toMatchObject({ remaining: { numerator: "1", denominator: "3" }, reserved: { numerator: "1", denominator: "3" } });
    expect(after.task.value.progress?.dependency_versions).toMatchObject({ device_state_version: after.device.value.device_state_version,
      liquid_path_version: after.device.value.liquid_path.version, sources: [{ inventory_id: after.inventory.entity_id, inventory_version: after.inventory.version }] });
    expect(after.task.value.budgets).toEqual(env.input.task.value.budgets);
    for (const inventory of env.input.inventories) if (inventory.entity_id !== after.inventory.entity_id) expect(env.writer.readInventory(inventory.entity_id)).toEqual(inventory);
    const source = replay(env); expect(source.readTask(after.task.entity_id)).toEqual(after.task); expect(source.readDevice(after.device.entity_id)).toEqual(after.device);
    expect(source.readInventory(after.inventory.entity_id)).toEqual(after.inventory);
    const bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
  });
  it.each(["库存", "内容", "期限"])("篡改%s拒绝且不追加日志", async field => {
    const env = await reserved(), draft = await settlement(env), forged = structuredClone(draft), before = views(env), bytes = Buffer.from(env.files.bytes);
    if (field === "库存") Reflect.set(forged.changes[2].replacement.value, "remaining", { numerator: "1", denominator: "1" });
    if (field === "内容") Reflect.set(forged.changes[1].replacement.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" });
    if (field === "期限") Reflect.set(clean(forged), "deadline_at", "1970-01-01T00:00:05.500Z");
    expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  });
  it("合法哈希的期限篡改被重放拒绝，保留原有效前缀", async () => {
    const env = await reserved(), draft = structuredClone(await settlement(env)), source = replay(env), boundary = source.status().last_verified_boundary;
    if (!boundary) throw new Error("Boundary required."); Reflect.set(clean(draft), "deadline_at", "1970-01-01T00:00:05.500Z");
    const { event_type, correlation, payload, ...fields } = draft;
    const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
      prev_record_hash: boundary.record_hash, event_id: fixtureId(3190), service_instance_id: binding.service_instance_id, segment_id: segment, recorded_at: "1970-01-01T00:00:04.000Z" });
    expect(() => source.consumeLine(encoded.bytes, segment)).toThrow("Intake pump effect does not match"); expect(source.status().last_verified_boundary).toEqual(boundary);
    expect(source.readTask(env.input.task.entity_id)).toEqual(env.current().task);
  });
  it("缺少登记拒绝结算并保留预留", async () => {
    const env = await reserved(), draft = await settlement(env, false), before = views(env), bytes = Buffer.from(env.files.bytes);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步前后原子发布三实体", async phase => {
    const env = await setup(); let draft = env.reserve;
    if (phase === EffectCommitPhase.Settle) { expect((await env.writer.commit(env.reserve)).status).toBe(WriteStatus.Durable); draft = await settlement(env); }
    const before = views(env), entered = gate(), released = gate(); env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.commit(draft);
    try { await Promise.race([entered.promise, pending.then(() => { throw new Error("Commit did not reach synchronization."); })]); expect(views(env)).toEqual(before); }
    finally { released.release(); }
    expect((await pending).status).toBe(WriteStatus.Durable); expect(views(env)).toEqual(draft.changes.map(change => change.replacement));
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留三实体", async phase => {
    const env = await setup(); let draft = env.reserve;
    if (phase === EffectCommitPhase.Settle) { expect((await env.writer.commit(env.reserve)).status).toBe(WriteStatus.Durable); draft = await settlement(env); }
    const before = views(env); env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
      message: "Injected clean intake failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
  });
  it("三实体基值交接后可重算原期限，副本发布保持源状态独立", async () => {
    const env = await reserved(), draft = await settlement(env), source = replay(env), boundary = source.status().last_verified_boundary;
    if (!boundary) throw new Error("Boundary required.");
    const before = views(env), copy = SimulationJournalReplay.claimRecoveryState(source.sealForRecovery(), 2, boundary, fixtureId(3191));
    const prepared = copy.business.prepare(snapshotBusinessCommit(draft, true)); expect(prepared.status).toBe(BusinessCommitPreparationStatus.Ready);
    if (prepared.status !== BusinessCommitPreparationStatus.Ready) throw new Error("Copied baseline required.");
    prepared.publish({ event_id: fixtureId(3192), record_seq: boundary.record_seq + 1, record_hash: "a".repeat(64), segment_id: fixtureId(3191), storage_epoch: 2 });
    expect(copy.business.readTask(env.input.task.entity_id)).toEqual(draft.changes[0].replacement); expect(copy.business.readInventory(env.current().inventory.entity_id)).toEqual(draft.changes[2].replacement);
    expect([source.readTask(env.input.task.entity_id), source.readDevice(env.input.device.entity_id), source.readInventory(env.current().inventory.entity_id)]).toEqual(before);
  });
  it("正式恢复保留入口占用与未决影响，拒绝旧成功候选", async () => {
    const env = await reserved(), draft = await settlement(env), original = Buffer.from(env.files.bytes), source = replay(env).sealForRecovery(), files = new MemoryJournalFiles();
    const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
      storage_epoch: 2, service_instance_id: fixtureId(3193), segment_id: fixtureId(3194), enable_simulation_commits: true, recovery_source: source });
    expect((await writer.commitRecovery({ recovery_event_id: fixtureId(3195), commit_id: fixtureId(3196), operation_id: fixtureId(3197), now_ms: 5000 })).status).toBe(WriteStatus.Durable);
    expect(writer.readTask(env.input.task.entity_id)?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: env.correlation.operation_id } });
    expect(writer.readInventory(env.current().inventory.entity_id)?.value).toMatchObject({ knowledge: StateCertainty.Unknown, remaining: null,
      reserved: env.current().inventory.value.reserved, unresolved_effects: [env.correlation.operation_id] });
    const before = [writer.readTask(env.input.task.entity_id), writer.readDevice(env.input.device.entity_id), writer.readInventory(env.current().inventory.entity_id)], bytes = Buffer.from(files.bytes);
    expect((await writer.commit(draft)).status).toBe(WriteStatus.Rejected);
    expect([writer.readTask(env.input.task.entity_id), writer.readDevice(env.input.device.entity_id), writer.readInventory(env.current().inventory.entity_id)]).toEqual(before);
    expect(files.bytes).toEqual(bytes); expect(env.files.bytes).toEqual(original);
  });
});
