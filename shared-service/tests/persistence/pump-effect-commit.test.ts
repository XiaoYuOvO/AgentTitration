import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { WaterStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import type { DurableReceipt, FactDraft } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPumpEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { valveDependencyVersions } from "../../src/application/actions/water-valve-context.js";
import { pumpEffectDraft } from "../../src/application/tasks/primitives/pump-effect-draft.js";
import { WaterPumpReservation } from "../../src/application/tasks/transfer/water-pump-transition.js";
import type { SavedPumpObservation } from "../../src/application/tasks/transfer/water-pump-transition.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";
import { createWaterValveContext } from "../fixtures/water-valve.js";
import { createWaterPumpContext, createWaterPumpObservation, waterPumpBinding as binding } from "../fixtures/water-pump.js";

const segment = fixtureId(1800), hash = (input: object) => createHash("sha256").update(canonicalJson(input)).digest("hex");
async function setup(later = false) {
  const base = createWaterValveContext(), pump = createWaterPumpContext(), files = new MemoryJournalFiles(), codec = createSimulationJournalCodec();
  const device = { ...base.device, value: { ...base.device.value, capabilities: { ...base.device.value.capabilities, SYRINGE: pump.device.value.capabilities.SYRINGE },
    resources: { ...base.device.value.resources, SYRINGE: pump.device.value.resources.SYRINGE } } };
  const progress = pump.task.value.progress;
  if (progress?.action !== ActionType.Water || progress.completed || !progress.transfer_progress) throw new Error("Pump progress unavailable.");
  const initial = { ...base, device, execution_identity: { unit_id: binding.unit_id, operation_id: binding.operation_id, pause_id: fixtureId(1403) }, task: { ...base.task, value: { ...base.task.value,
    progress: { ...progress, transfer_progress: { ...progress.transfer_progress }, dependency_versions: valveDependencyVersions(device) } } } };
  if (later) {
    Object.assign(initial.task.value.progress, { delivered_steps: "40", batch_steps: "60", batch_index: 1 });
    Reflect.set(initial.task.value.progress.transfer_progress!, "selected_steps", "60");
    Object.assign(initial.task.value.budgets[0]!, { used_steps: "40", reserved_steps: "60" });
  }
  const writer = new JournalWriter({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    service_instance_id: binding.service_instance_id, segment_id: segment, enable_simulation_commits: true });
  const input = await seedWaterPosition(writer, initial), reservation = WaterPumpReservation.create(input), unit = reservation.unit;
  const correlation = { task_id: input.task.entity_id, action_id: unit.next_progress.action_id, unit_id: unit.unit_id, operation_id: unit.operation_id };
  const reserve = pumpEffectDraft(reservation.reservation, fixtureId(1207), correlation, input.now_ms);
  return { input, files, writer, codec, reservation, correlation, reserve };
}
type Scenario = Awaited<ReturnType<typeof setup>>;
function views(state: Pick<Scenario, "writer" | "input">) {
  return [state.writer.readTask(state.input.task.entity_id), state.writer.readDevice(state.input.device.entity_id),
    ...state.input.inventories.map(inventory => state.writer.readInventory(inventory.entity_id))];
}
function current(state: Scenario) {
  const task = state.writer.readTask(state.input.task.entity_id), device = state.writer.readDevice(state.input.device.entity_id);
  if (!task || !device) throw new Error("Current entities unavailable."); return { task, device, now_ms: 2000 };
}
function settlement(state: Scenario, saved: SavedPumpObservation) {
  return pumpEffectDraft(state.reservation.settle(current(state), binding, saved, fixtureId(1208)), fixtureId(1208), state.correlation, 2000);
}
async function reserved() { const state = await setup(); expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable); return state; }
type FactEvent = JournalEventType.SendIntent | JournalEventType.ProtocolRegistered | JournalEventType.DeviceObservation;
type FactEdits = Readonly<{ order?: readonly FactEvent[]; registered?: boolean;
  intent?: (draft: Extract<FactDraft, { event_type: JournalEventType.SendIntent }>) => void;
  registration?: (draft: Extract<FactDraft, { event_type: JournalEventType.ProtocolRegistered }>) => void;
  observation?: (draft: Extract<FactDraft, { event_type: JournalEventType.DeviceObservation }>) => void }>;
async function evidence(state: Scenario, edits: FactEdits = {}): Promise<SavedPumpObservation> {
  const good = createWaterPumpObservation(state.reservation), { event_id: _event, ...payload } = structuredClone(good.fact);
  const correlation = { ...state.correlation, communication_generation: binding.communication_generation, pico_request_id: binding.pico_request_id }, snapshot = state.input.task.value.snapshot;
  const intent: Extract<FactDraft, { event_type: JournalEventType.SendIntent }> = { event_type: JournalEventType.SendIntent, correlation, payload: {
    operation_id: state.reservation.unit.operation_id, unit_id: state.reservation.unit.unit_id, command: state.reservation.unit.command,
    communication_generation: binding.communication_generation, pico_request_id: binding.pico_request_id, frame: canonicalJson(state.reservation.unit.command),
    resources: state.reservation.resources, member_effects: state.reservation.unit.member_effects, reservation_commit_ids: [state.reserve.commit_id], target_operation_id: null,
    snapshot_refs: { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) } } };
  const { observation: _observation, ...identity } = payload;
  const registration: Extract<FactDraft, { event_type: JournalEventType.ProtocolRegistered }> = { event_type: JournalEventType.ProtocolRegistered,
    correlation, payload: { ...identity, fact_key: `${identity.operation_id}/registered`, evidence_id: fixtureId(1501) } };
  const observed: Extract<FactDraft, { event_type: JournalEventType.DeviceObservation }> = { event_type: JournalEventType.DeviceObservation, correlation, payload };
  edits.intent?.(intent); edits.registration?.(registration); edits.observation?.(observed);
  const facts = { [JournalEventType.SendIntent]: intent, [JournalEventType.ProtocolRegistered]: registration, [JournalEventType.DeviceObservation]: observed };
  let receipt: DurableReceipt | undefined;
  for (const event of edits.order ?? [JournalEventType.SendIntent, JournalEventType.ProtocolRegistered, JournalEventType.DeviceObservation]) {
    if (event === JournalEventType.ProtocolRegistered && edits.registered === false) continue;
    const saved = await state.writer.recordFact(facts[event]); if (saved.status !== WriteStatus.Durable) throw new Error("Fact was not durable.");
    if (event === JournalEventType.DeviceObservation) receipt = saved.receipt;
  }
  if (!receipt) throw new Error("Observation receipt unavailable."); return { receipt, fact: { ...good.fact, event_id: receipt.event_id } };
}
function replay(bytes: Buffer) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").split("\n").slice(0, -1)) source.consumeLine(Buffer.from(`${line}\n`), segment);
  return source;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function expectReplayReject(state: Scenario, draft: SimulationPumpEffectDraft) {
  const source = replay(state.files.bytes), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = draft;
  const before = [source.readTask(state.input.task.entity_id), source.readDevice(state.input.device.entity_id)];
  const encoded = state.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
    prev_record_hash: boundary.record_hash, event_id: fixtureId(1910), service_instance_id: binding.service_instance_id,
    segment_id: segment, recorded_at: "1970-01-01T00:00:03.000Z" });
  expect(() => source.consumeLine(encoded.bytes, segment)).toThrow("Pump effect does not match"); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect([source.readTask(state.input.task.entity_id), source.readDevice(state.input.device.entity_id)]).toEqual(before);
}
describe("排液泵两实体提交的私存重算与重放", () => {
  it.each([false, true])("完整事实链精确结算并累计预算，支持重放和同内容重试（后续批次=%s）", async later => {
    const state = await setup(later); expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable);
    const before = views(state), saved = await evidence(state), draft = settlement(state, saved);
    expect((await state.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    const { task, device } = current(state);
    expect(task.value).toMatchObject({ status: TaskStatus.Running, inflight_unit: null, progress_seq: 3, budgets: [{ used_steps: "100", reserved_steps: "0" }],
      progress: { stage: WaterStage.Dispense, delivered_steps: "100", completed: false, transfer_progress: { stage: TransferStage.LiftAfter, confirmed_steps: later ? "60" : "100" } } });
    expect(device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known, version: state.input.device.value.liquid_path.version + 2,
      syringe_contents: { value: { volume_nl: { numerator: later ? "1000" : "0", denominator: "1" }, source_id: fixtureId(43) } }, skip_basis: { liquid_path_version: state.input.device.value.liquid_path.version + 2 } });
    expect(device.value.liquid_path.syringe_contents.evidence_ids).toContain(saved.receipt.event_id);
    expect(device.value.liquid_path.last_source).toEqual(state.input.device.value.liquid_path.last_source); expect(views(state).slice(2)).toEqual(before.slice(2));
    const source = replay(state.files.bytes); expect(source.readTask(task.entity_id)).toEqual(task); expect(source.readDevice(device.entity_id)).toEqual(device);
    const boundary = source.status().last_verified_boundary!, fork = SimulationJournalReplay.claimRecoveryState(source.sealForRecovery(), 2, boundary, fixtureId(1801));
    expect(fork.business.prepare(snapshotBusinessCommit(draft, true)).status).toBe(WriteStatus.AlreadyCommitted);
    const bytes = Buffer.from(state.files.bytes); expect((await state.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted); expect(state.files.bytes).toEqual(bytes);
  }, 30000);
  it("篡改原余量候选、进度和预算不能写入", async () => {
    const state = await setup(), before = views(state), bytes = Buffer.from(state.files.bytes);
    const changes = [(draft: SimulationPumpEffectDraft) => Reflect.set(draft.changes[1].replacement.value.liquid_path.syringe_contents.candidate!.value.volume_nl, "numerator", "9999"),
      (draft: SimulationPumpEffectDraft) => Reflect.set(draft.changes[0].replacement.value.progress!, "node_index", 99),
      (draft: SimulationPumpEffectDraft) => Reflect.set(draft.changes[0].replacement.value.budgets[0]!, "reserved_steps", "99")];
    for (const change of changes) { const forged = structuredClone(state.reserve); change(forged); expect((await state.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
      expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes); }
  });
  it.each([
    { name: "缺少登记", edits: { registered: false } },
    { name: "登记早于意图", edits: { order: [JournalEventType.ProtocolRegistered, JournalEventType.SendIntent, JournalEventType.DeviceObservation] as const } },
    { name: "观测早于登记", edits: { order: [JournalEventType.SendIntent, JournalEventType.DeviceObservation, JournalEventType.ProtocolRegistered] as const } },
    { name: "错误原预留", edits: { intent: (draft: Extract<FactDraft, { event_type: JournalEventType.SendIntent }>) => Reflect.set(draft.payload, "reservation_commit_ids", [fixtureId(1999)]) } },
    { name: "错误资源", edits: { intent: (draft: Extract<FactDraft, { event_type: JournalEventType.SendIntent }>) => Reflect.set(draft.payload, "resources", []) } },
    { name: "错误快照", edits: { intent: (draft: Extract<FactDraft, { event_type: JournalEventType.SendIntent }>) => Reflect.set(draft.payload.snapshot_refs, "calibration_hash", "0".repeat(64)) } },
    { name: "错误原实例", edits: { registration: (draft: Extract<FactDraft, { event_type: JournalEventType.ProtocolRegistered }>) => Reflect.set(draft.payload, "originating_service_instance_id", fixtureId(1999)) } },
    { name: "错误通信代次", edits: { observation: (draft: Extract<FactDraft, { event_type: JournalEventType.DeviceObservation }>) => Reflect.set(draft.payload, "observed_communication_generation", fixtureId(1999)) } },
    { name: "UNKNOWN", edits: { observation: (draft: Extract<FactDraft, { event_type: JournalEventType.DeviceObservation }>) => {
      if (draft.payload.observation.kind !== ObservationKind.Terminal) throw new Error("Terminal unavailable.");
      Reflect.set(draft.payload.observation.result, "result_code", TerminalCode.Unknown); Reflect.set(draft.payload.observation.result, "effect", Effect.Unknown);
    } } },
    { name: "发送脉冲不足", edits: { observation: (draft: Extract<FactDraft, { event_type: JournalEventType.DeviceObservation }>) => {
      if (draft.payload.observation.kind !== ObservationKind.Terminal || !("payload" in draft.payload.observation.result)) throw new Error("Payload unavailable.");
      Reflect.set(draft.payload.observation.result.payload, "sent_steps", -99);
    } } },
  ])("$name 时拒绝调用方伪造的完整成功候选", async ({ edits }) => {
    const state = await reserved(), saved = await evidence(state, edits), before = views(state), bytes = Buffer.from(state.files.bytes);
    expect((await state.writer.commit(settlement(state, saved))).status).toBe(WriteStatus.Rejected); expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes);
  });
  it.each([true, false])("原预留原生编号与事实绑定（匹配=%s）", async matched => {
    const state = await setup(), reserve = { ...state.reserve, correlation: { ...state.correlation, communication_generation: binding.communication_generation,
      pico_request_id: matched ? binding.pico_request_id : binding.pico_request_id + 1 } };
    expect((await state.writer.commit(reserve)).status).toBe(WriteStatus.Durable);
    const draft = settlement(state, await evidence(state)), before = views(state), bytes = Buffer.from(state.files.bytes);
    expect((await state.writer.commit(draft)).status).toBe(matched ? WriteStatus.Durable : WriteStatus.Rejected);
    if (!matched) { expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes); expectReplayReject(state, draft); }
  });
  it("预留以前的意图不能用于本次结算", async () => {
    const state = await setup(), saved = await evidence(state); expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable);
    const before = views(state), bytes = Buffer.from(state.files.bytes); expect((await state.writer.commit(settlement(state, saved))).status).toBe(WriteStatus.Rejected);
    expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes);
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步后才一起发布任务及设备", async phase => {
    const state = await setup(); let draft = state.reserve;
    if (phase === EffectCommitPhase.Settle) { expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable); draft = settlement(state, await evidence(state)); }
    const before = views(state), entered = gate(), released = gate(); state.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = state.writer.commit(draft);
    try { await entered.promise; expect(views(state)).toEqual(before); released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      expect(views(state).slice(0, 2)).toEqual(draft.changes.map(change => change.replacement)); expect(views(state).slice(2)).toEqual(before.slice(2)); }
    finally { released.release(); }
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留此前两实体", async phase => {
    const state = await setup(); let draft = state.reserve;
    if (phase === EffectCommitPhase.Settle) { expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable); draft = settlement(state, await evidence(state)); }
    const before = views(state); state.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null,
      message: "Injected pump sync failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await state.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(views(state)).toEqual(before);
  });
  it("排队旧预留在前序预留发布后拒绝，保留前序两实体", async () => {
    const state = await setup(), original = WaterPumpReservation.create({ ...state.input, execution_identity: { unit_id: fixtureId(1950), operation_id: fixtureId(1951) } });
    const stale = pumpEffectDraft(original.reservation, fixtureId(1952), { ...state.correlation, unit_id: original.unit.unit_id, operation_id: original.unit.operation_id }, state.input.now_ms);
    const entered = gate(), released = gate(); state.files.beforeSync = async () => { entered.release(); await released.promise; };
    const first = state.writer.commit(state.reserve);
    try { await entered.promise; const queued = state.writer.commit(stale); released.release(); expect((await first).status).toBe(WriteStatus.Durable);
      const before = views(state), bytes = Buffer.from(state.files.bytes); expect((await queued).status).toBe(WriteStatus.Rejected); expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes); }
    finally { released.release(); }
  });
  it("合法哈希的余量和预算篡改均由写入器及重放拒绝", async () => {
    const state = await reserved(), draft = settlement(state, await evidence(state)), before = views(state), bytes = Buffer.from(state.files.bytes);
    const changes = [(copy: SimulationPumpEffectDraft) => Reflect.set(copy.changes[1].replacement.value.liquid_path.syringe_contents.value!.volume_nl, "numerator", "1"),
      (copy: SimulationPumpEffectDraft) => Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "used_steps", "99")];
    for (const change of changes) { const forged = structuredClone(draft); change(forged); expect((await state.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
      expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes); expectReplayReject(state, forged); }
  });
  it("私存基值交接可重算，正式恢复保留在途并拒绝旧结算", async () => {
    const state = await reserved(), draft = settlement(state, await evidence(state)), original = Buffer.from(state.files.bytes);
    const check = replay(original), boundary = check.status().last_verified_boundary!, copy = SimulationJournalReplay.claimRecoveryState(check.sealForRecovery(), 2, boundary, fixtureId(1801));
    const prepared = copy.business.prepare(snapshotBusinessCommit(draft, true)); expect(prepared.status).toBe(BusinessCommitPreparationStatus.Ready);
    if (prepared.status !== BusinessCommitPreparationStatus.Ready) throw new Error("Copied pump baseline unavailable.");
    prepared.publish({ event_id: fixtureId(1802), record_seq: boundary.record_seq + 1, record_hash: "a".repeat(64), segment_id: fixtureId(1801), storage_epoch: 2 });
    expect(copy.business.readTask(state.input.task.entity_id)).toEqual(draft.changes[0].replacement);
    expect(check.readTask(state.input.task.entity_id)).toEqual(state.writer.readTask(state.input.task.entity_id)); expect(check.readDevice(state.input.device.entity_id)).toEqual(state.writer.readDevice(state.input.device.entity_id));
    const source = replay(original).sealForRecovery(), files = new MemoryJournalFiles(), writer = new JournalWriter({ files, handle: files.handle, codec: state.codec,
      service_instance_id: fixtureId(1901), segment_id: fixtureId(1902), initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
      storage_epoch: 2, enable_simulation_commits: true, recovery_source: source });
    expect((await writer.commitRecovery({ recovery_event_id: fixtureId(1903), commit_id: fixtureId(1904), operation_id: fixtureId(1905), now_ms: 3000 })).status).toBe(WriteStatus.Durable);
    expect(writer.readTask(state.input.task.entity_id)?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: state.correlation.operation_id } });
    expect(writer.readDevice(state.input.device.entity_id)?.value.unresolved_effects).toContain(state.correlation.operation_id);
    const before = [writer.readTask(state.input.task.entity_id), writer.readDevice(state.input.device.entity_id)], recovered = Buffer.from(files.bytes);
    expect((await writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect([writer.readTask(state.input.task.entity_id), writer.readDevice(state.input.device.entity_id)]).toEqual(before);
    expect(files.bytes).toEqual(recovered); expect(state.files.bytes).toEqual(original);
  });
});
