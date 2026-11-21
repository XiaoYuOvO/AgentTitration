import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CleanStage, TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { CounterSource, Effect, EvidenceBasis, ReferenceKind, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import type { DeviceObservation } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { preCleanPositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { positionEffectDraft } from "../../src/application/tasks/primitives/position-effect-draft.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createCleanPositionContext } from "../fixtures/clean-position.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { waterPositionBinding as binding, createWaterPositionObservation } from "../fixtures/water-position.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";

type Stage = CleanStage.Lift | CleanStage.Waste | CleanStage.Lower;
const segment = fixtureId(2700), anchor = { position_commit_id: fixtureId(2701), position_operation_id: fixtureId(2702) };
const identity = { ...anchor, unit_id: fixtureId(2703), commit_id: fixtureId(2704) }, operation_id = fixtureId(2705);
const hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex");
function inputFor(stage: Stage, motion: boolean): ActionContext {
  const previous = { [CleanStage.Lift]: CleanStage.Inspect, [CleanStage.Waste]: CleanStage.Lift, [CleanStage.Lower]: CleanStage.Waste };
  const input = createCleanPositionContext(previous[stage]), definition = ValidatedTaskDefinition.create(input.task), progress = input.task.value.progress;
  if (!definition || progress?.action !== ActionType.Add) throw new Error("Fixed add required.");
  const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: definition.snapshot.actions.pre_clean.waste_id });
  const at = (axis: typeof input.device.value.resources.Z, value: number) => {
    if (axis.position.knowledge !== StateCertainty.Known || axis.board_position.knowledge !== StateCertainty.Known) throw new Error("Known axis required.");
    return { ...axis, position: { ...axis.position, value }, board_position: { ...axis.board_position, value } };
  };
  const resources = input.device.value.resources, device = { ...input.device, value: { ...input.device.value, platform_version: motion ? 4 : null,
    resources: { ...resources, X: at(resources.X, motion && stage === CleanStage.Lower ? 10 : target.x_steps),
      Y: at(resources.Y, motion && stage === CleanStage.Lower ? -20 : target.y_steps),
      Z: { ...at(resources.Z, stage === CleanStage.Lift || (motion && stage === CleanStage.Waste) ? 100 : 0),
        resource_version: motion && stage === CleanStage.Waste ? 2 : null } } } };
  return { ...input, device, task: { ...input.task, value: { ...input.task.value, progress: { ...progress, dependency_versions: intakeDependencyVersions(device, []) } } } };
}
async function settlePosition(writer: JournalWriter, input: ActionContext) {
  const reservation = preCleanPositionPolicy.createReservation(input), unit = reservation.unit, snapshot = input.task.value.snapshot;
  const correlation = { task_id: input.task.entity_id, action_id: fixtureId(201), unit_id: unit.unit_id, operation_id: unit.operation_id,
    communication_generation: binding.communication_generation, pico_request_id: binding.pico_request_id };
  expect((await writer.commit(positionEffectDraft(reservation.reservation, fixtureId(2750), correlation, input.now_ms))).status).toBe(WriteStatus.Durable);
  const good = createWaterPositionObservation(reservation), { event_id: _event, observation, ...factIdentity } = good.fact;
  expect((await writer.recordFact({ event_type: JournalEventType.SendIntent, correlation, payload: { operation_id: unit.operation_id,
    unit_id: unit.unit_id, command: unit.command, communication_generation: binding.communication_generation, pico_request_id: binding.pico_request_id,
    frame: canonicalJson(unit.command), resources: reservation.resources, member_effects: unit.member_effects, reservation_commit_ids: [fixtureId(2750)], target_operation_id: null,
    snapshot_refs: { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) } } })).status).toBe(WriteStatus.Durable);
  expect((await writer.recordFact({ event_type: JournalEventType.ProtocolRegistered, correlation,
    payload: { ...factIdentity, fact_key: `${unit.operation_id}/registered`, evidence_id: fixtureId(2752) } })).status).toBe(WriteStatus.Durable);
  const written = await writer.recordFact({ event_type: JournalEventType.DeviceObservation, correlation, payload: { ...factIdentity, observation } });
  if (written.status !== WriteStatus.Durable) throw new Error("Motion observation unavailable.");
  const current = { task: writer.readTask(input.task.entity_id)!, device: writer.readDevice(input.device.entity_id)!, now_ms: 1500 };
  const transition = reservation.settle(current, binding, { fact: { ...good.fact, event_id: written.receipt.event_id }, receipt: written.receipt }, fixtureId(2751));
  expect((await writer.commit(positionEffectDraft(transition, fixtureId(2751), correlation, 1500))).status).toBe(WriteStatus.Durable);
  return { position_commit_id: fixtureId(2751), position_operation_id: unit.operation_id };
}
async function setup(stage: Stage = CleanStage.Waste, motion = false) {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec();
  const writer = new JournalWriter({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    service_instance_id: binding.service_instance_id, segment_id: segment, enable_simulation_commits: true });
  const input = await seedWaterPosition(writer, inputFor(stage, motion)), position = motion ? await settlePosition(writer, input) : anchor;
  if (!motion) expect((await writer.commit(preCleanPositionPolicy.prepareAdvance(input, position.position_commit_id, { operation_id: position.position_operation_id }))).status).toBe(WriteStatus.Durable);
  const current = () => ({ task: writer.readTask(input.task.entity_id)!, device: writer.readDevice(input.device.entity_id)!, now_ms: 1500 });
  return { files, writer, codec, input, current, anchor: position };
}
type Scenario = Awaited<ReturnType<typeof setup>>;
async function candidate(env: Scenario, missingTerminal = false) {
  const before = env.current(), context = preCleanPositionPolicy.createQuery(before), snapshot = before.task.value.snapshot;
  const correlation = { task_id: before.task.entity_id, action_id: fixtureId(201), unit_id: identity.unit_id,
    operation_id, communication_generation: binding.communication_generation, pico_request_id: 9 };
  const factIdentity = { operation_id, originating_service_instance_id: binding.service_instance_id,
    originating_communication_generation: binding.communication_generation, observed_communication_generation: binding.communication_generation,
    pico_request_id: 9, observed_at: "1970-01-01T00:00:01.500Z" };
  expect((await env.writer.recordFact({ event_type: JournalEventType.SendIntent, correlation, payload: {
    operation_id, unit_id: identity.unit_id, command: context.command, communication_generation: binding.communication_generation, pico_request_id: 9,
    frame: canonicalJson(context.command), resources: [context.resource], member_effects: [], reservation_commit_ids: [env.anchor.position_commit_id], target_operation_id: null,
    snapshot_refs: { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) } } })).status).toBe(WriteStatus.Durable);
  expect((await env.writer.recordFact({ event_type: JournalEventType.ProtocolRegistered, correlation,
    payload: { ...factIdentity, fact_key: `${operation_id}/registered`, evidence_id: fixtureId(2710) } })).status).toBe(WriteStatus.Durable);
  const axis = before.device.value.resources.Z, z = axis.position.value;
  const state = { state_version: 8, resource_version: 3, ref_kind: ReferenceKind.Manual, estimated_steps: z, board_steps: z,
    board_source: CounterSource.Command, output_us: null, busy: false, age_ms: 0, fault_code: "NONE" };
  const terminal: DeviceObservation = { kind: ObservationKind.Terminal, result: { operation: NativeOperation.State, result_code: TerminalCode.Ok,
    reason: "NONE", effect: Effect.None, basis: EvidenceBasis.Software, payload: context.resource === DeviceResource.Platform
      ? { state_version: 8, platform_version: 4, x_ref: ReferenceKind.Manual, x_est: before.device.value.resources.X.position.value,
        y_ref: ReferenceKind.Manual, y_est: before.device.value.resources.Y.position.value, z_ref: ReferenceKind.Manual, z_est: z, z_safe: true } : state } };
  async function save(observation: DeviceObservation, id: number) {
    const fact = { ...factIdentity, fact_key: `${operation_id}/${id}`, evidence_id: fixtureId(id), observation };
    const written = await env.writer.recordFact({ event_type: JournalEventType.DeviceObservation, correlation, payload: fact });
    if (written.status !== WriteStatus.Durable) throw new Error("Query observation unavailable.");
    return { fact: { ...fact, event_id: written.receipt.event_id }, receipt: written.receipt };
  }
  const selected = context.resource === DeviceResource.Platform ? await save(terminal, 2711) : await (async () => {
    if (!missingTerminal) await save(terminal, 2711);
    return save({ kind: ObservationKind.ResourceState, resource: DeviceResource.Z, state }, 2712);
  })();
  return context.prepare(selected, { ...identity, ...env.anchor }, correlation);
}
function replay(files: MemoryJournalFiles) {
  const source = new SimulationJournalReplay(2);
  for (const line of files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), segment);
  return source;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

describe("前置清洗定位的新鲜查询", () => {
  it.each([CleanStage.Lift, CleanStage.Waste, CleanStage.Lower] as const)("%s 刷新完整依赖，保持父子阶段并完整重放", async stage => {
    const env = await setup(stage), before = env.current(), draft = await candidate(env);
    expect(draft.payload.resource).toBe(stage === CleanStage.Waste ? DeviceResource.Platform : DeviceResource.Z);
    expect(Object.isFrozen(draft.changes[0].replacement)).toBe(true);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted);
    const after = env.current(), progress = after.task.value.progress;
    if (progress?.action !== ActionType.Add) throw new Error("Add progress required.");
    expect(progress).toEqual({ ...before.task.value.progress, dependency_versions: intakeDependencyVersions(after.device, []) });
    expect(progress.dependency_versions).toMatchObject({ valve_version: 2, liquid_path_version: 7 });
    expect(after.task.version).toBe(before.task.version + 1); expect(after.task.value.task_version).toBe(before.task.value.task_version + 1);
    expect(after.task.value.progress_seq).toBe(before.task.value.progress_seq + 1); expect(after.device.version).toBe(before.device.version + 1);
    expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path);
    for (const inventory of env.input.inventories) expect(env.writer.readInventory(inventory.entity_id)).toEqual(inventory);
    const source = replay(env.files); expect(source.readTask(after.task.entity_id)).toEqual(after.task); expect(source.readDevice(after.device.entity_id)).toEqual(after.device);
  });
  it.each([CleanStage.Waste, CleanStage.Lower] as const)("实际运动成功结算后，%s 查询直接刷新并重放", async stage => {
    const env = await setup(stage, true), before = env.current(), draft = await candidate(env);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    const after = env.current(); expect(after.task.value.progress).toEqual({ ...before.task.value.progress, dependency_versions: intakeDependencyVersions(after.device, []) });
    expect(after.device.value.liquid_path).toEqual(env.input.device.value.liquid_path); expect(after.task.value.budgets).toEqual(env.input.task.value.budgets);
    const source = replay(env.files); expect(source.readTask(after.task.entity_id)).toEqual(after.task); expect(source.readDevice(after.device.entity_id)).toEqual(after.device);
  });
  it("旧锚点及篡改完整依赖均拒绝且不追加记录", async () => {
    const env = await setup(), draft = await candidate(env), before = env.current(), bytes = Buffer.from(env.files.bytes), replacement = draft.changes[0].replacement;
    const progress = replacement.value.progress; if (!progress) throw new Error("Progress required.");
    const invalid = [{ ...draft, payload: { ...draft.payload, position_commit_id: fixtureId(2799) } },
      { ...draft, changes: [{ ...draft.changes[0], replacement: { ...replacement, value: { ...replacement.value,
        progress: { ...progress, dependency_versions: { ...progress.dependency_versions, valve_version: 99 } } } } }, draft.changes[1]] }];
    for (const forged of invalid) expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
    expect(env.current()).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  });
  it("Z 缺少原终态时保留两实体", async () => {
    const env = await setup(CleanStage.Lower), draft = await candidate(env, true), before = env.current(), bytes = Buffer.from(env.files.bytes);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect(env.current()).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  });
  it("非空针筒、未知内容和失效液路依赖拒绝查询", async () => {
    const env = await setup(CleanStage.Lift), input = env.current(), path = input.device.value.liquid_path;
    if (path.knowledge !== StateCertainty.Known) throw new Error("Known path required.");
    const unknown = createActionContext().device.value.liquid_path.syringe_contents;
    if (unknown.knowledge !== StateCertainty.Unknown) throw new Error("Unknown contents required.");
    const paths: ActionContext["device"]["value"]["liquid_path"][] = [{ ...path, syringe_contents: { ...path.syringe_contents, value: { ...path.syringe_contents.value, volume_nl: { numerator: "1", denominator: "1000" } } } },
      { ...path, knowledge: StateCertainty.Unknown as const, syringe_contents: unknown },
      { ...path, version: path.version + 1 }];
    for (const liquid_path of paths) expect(() => preCleanPositionPolicy.createQuery({ ...input, device: { ...input.device, value: { ...input.device.value, liquid_path } } }))
      .toThrowError(expect.objectContaining({ code: WaterPositionErrorCode.PreconditionFailed }));
  });
  it("同步前保留旧两实体，成功后同时发布", async () => {
    const env = await setup(), draft = await candidate(env), before = env.current(), entered = gate(), released = gate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.commit(draft);
    try { await entered.promise; expect(env.current()).toEqual(before); } finally { released.release(); }
    expect((await pending).status).toBe(WriteStatus.Durable); expect(env.current().task).toEqual(draft.changes[0].replacement); expect(env.current().device).toEqual(draft.changes[1].replacement);
  });
  it("同步失败保留旧两实体", async () => {
    const env = await setup(), draft = await candidate(env), before = env.current();
    env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected sync failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(env.current()).toEqual(before);
  });
  it("重放交接的锚点及事实可重算清洗查询，副本发布保持原状态独立", async () => {
    const env = await setup(), draft = await candidate(env), before = env.current(), source = replay(env.files), boundary = source.status().last_verified_boundary;
    if (!boundary) throw new Error("Boundary required.");
    const copy = SimulationJournalReplay.claimRecoveryState(source.sealForRecovery(), 2, boundary, fixtureId(2713));
    const prepared = copy.business.prepare(snapshotBusinessCommit(draft, true));
    expect(prepared.status).toBe(BusinessCommitPreparationStatus.Ready); if (prepared.status !== BusinessCommitPreparationStatus.Ready) throw new Error("Copied anchor unavailable.");
    prepared.publish({ event_id: fixtureId(2714), record_seq: boundary.record_seq + 1, record_hash: "a".repeat(64), segment_id: fixtureId(2713), storage_epoch: 2 });
    expect(copy.business.readTask(before.task.entity_id)).toEqual(draft.changes[0].replacement); expect(copy.business.readDevice(before.device.entity_id)).toEqual(draft.changes[1].replacement);
    expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
  });
});
