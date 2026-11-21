import { WaterStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import type { DurableReceipt, FactDraft } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import type { SimulationValveEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { valveEffectDraft } from "../../src/application/tasks/primitives/valve-effect-draft.js";
import { WaterValveReservation } from "../../src/application/tasks/transfer/water-valve-transition.js";
import type { SavedValveObservation } from "../../src/application/tasks/transfer/water-valve-transition.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";
import { createWaterValveContext, createWaterValveObservation, waterValveBinding as binding } from "../fixtures/water-valve.js";

const segment = fixtureId(1800), hash = (input: object) => createHash("sha256").update(canonicalJson(input)).digest("hex");
async function setup() {
  const input = createWaterValveContext(), files = new MemoryJournalFiles(), codec = createSimulationJournalCodec();
  Reflect.set(input.device.value.liquid_path.valve.output_us, "value", 500);
  const writer = new JournalWriter({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    service_instance_id: binding.service_instance_id, segment_id: segment, enable_simulation_commits: true });
  const context = await seedWaterPosition(writer, input), reservation = WaterValveReservation.create(context), unit = reservation.unit;
  const correlation = { task_id: context.task.entity_id, action_id: unit.next_progress.action_id, unit_id: unit.unit_id, operation_id: unit.operation_id };
  const reserve = valveEffectDraft(reservation.reservation, fixtureId(1207), correlation, input.now_ms);
  return { input: context, files, writer, codec, reservation, correlation, reserve };
}
type Scenario = Awaited<ReturnType<typeof setup>>;
function views(state: Pick<Scenario, "writer" | "input">) {
  return [state.writer.readTask(state.input.task.entity_id), state.writer.readDevice(state.input.device.entity_id),
    ...state.input.inventories.map(inventory => state.writer.readInventory(inventory.entity_id))];
}
function current(state: Scenario) {
  const task = state.writer.readTask(state.input.task.entity_id), device = state.writer.readDevice(state.input.device.entity_id);
  if (!task || !device) throw new Error("Current entities unavailable."); return { task, device, now_ms: 1500 };
}
function settlement(state: Scenario, saved: SavedValveObservation) {
  return valveEffectDraft(state.reservation.settle(current(state), binding, saved, fixtureId(1208)), fixtureId(1208), state.correlation, 1500);
}
async function reserved() { const state = await setup(); expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable); return state; }
type FactEvent = JournalEventType.SendIntent | JournalEventType.ProtocolRegistered | JournalEventType.DeviceObservation;
type FactEdits = Readonly<{ order?: readonly FactEvent[]; registered?: boolean;
  intent?: (draft: Extract<FactDraft, { event_type: JournalEventType.SendIntent }>) => void;
  registration?: (draft: Extract<FactDraft, { event_type: JournalEventType.ProtocolRegistered }>) => void;
  observation?: (draft: Extract<FactDraft, { event_type: JournalEventType.DeviceObservation }>) => void }>;
async function evidence(state: Scenario, edits: FactEdits = {}): Promise<SavedValveObservation> {
  const good = createWaterValveObservation(state.reservation), { event_id: _event, ...payload } = structuredClone(good.fact);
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
  const rebuilt = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").split("\n").slice(0, -1)) rebuilt.consumeLine(Buffer.from(`${line}\n`), segment);
  return rebuilt;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("阀两实体提交的私存重算与重放", () => {
  it("完整阀事实链结算输出及泵阶段，完整重放保留去重身份", async () => {
    const state = await reserved(), before = views(state), saved = await evidence(state), draft = settlement(state, saved);
    expect((await state.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    const task = state.writer.readTask(state.input.task.entity_id), device = state.writer.readDevice(state.input.device.entity_id);
    expect(task?.value).toMatchObject({ status: TaskStatus.Running, inflight_unit: null, progress_seq: 3,
      progress: { stage: WaterStage.Dispense, transfer_progress: { stage: TransferStage.Pump, confirmed_steps: "0" } }, budgets: state.input.task.value.budgets });
    expect(device?.value.liquid_path).toMatchObject({ version: 9, knowledge: StateCertainty.Known, invalidated_by: null,
      valve: { valve_version: 4, output_us: { value: 1500, evidence_ids: [saved.receipt.event_id] } }, skip_basis: { liquid_path_version: 9 } });
    expect(device?.value.liquid_path.syringe_contents).toEqual(state.input.device.value.liquid_path.syringe_contents);
    expect(device?.value.liquid_path.last_source).toEqual(state.input.device.value.liquid_path.last_source);
    expect(views(state).slice(2)).toEqual(before.slice(2));
    const rebuilt = replay(state.files.bytes); expect(rebuilt.readTask(state.input.task.entity_id)).toEqual(task); expect(rebuilt.readDevice(state.input.device.entity_id)).toEqual(device);
    const boundary = rebuilt.status().last_verified_boundary!;
    const forked = SimulationJournalReplay.claimRecoveryState(rebuilt.sealForRecovery(), 2, boundary, fixtureId(1801));
    expect(forked.business.prepare(snapshotBusinessCommit(draft, true)).status).toBe(WriteStatus.AlreadyCommitted);
    const bytes = Buffer.from(state.files.bytes); expect((await state.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted); expect(state.files.bytes).toEqual(bytes);
  }, 30000);
  it("原输出基值、单元、进度及预算篡改不能写入", async () => {
    const state = await setup(), before = views(state), bytes = Buffer.from(state.files.bytes);
    const alterations = [(draft: SimulationValveEffectDraft) => Reflect.set(draft.changes[1].replacement.value.liquid_path.valve.output_us.candidate!, "value", 1600),
      (draft: SimulationValveEffectDraft) => Reflect.set(draft.changes[0].replacement.value.inflight_unit!, "unit_id", fixtureId(1999)),
      (draft: SimulationValveEffectDraft) => Reflect.set(draft.changes[0].replacement.value.progress!, "node_index", 99),
      (draft: SimulationValveEffectDraft) => Reflect.set(draft.changes[0].replacement.value.budgets[0]!, "reserved_steps", "99")];
    for (const alter of alterations) {
      const forged = structuredClone(state.reserve); alter(forged); expect((await state.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
      expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes);
    }
    expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable);
  });
  it.each([
    { name: "缺少登记", edits: { registered: false } },
    { name: "登记早于意图", edits: { order: [JournalEventType.ProtocolRegistered, JournalEventType.SendIntent, JournalEventType.DeviceObservation] as const } },
    { name: "观测早于登记", edits: { order: [JournalEventType.SendIntent, JournalEventType.DeviceObservation, JournalEventType.ProtocolRegistered] as const } },
    { name: "原预留错误", edits: { intent: (draft: Extract<FactDraft, { event_type: JournalEventType.SendIntent }>) => Reflect.set(draft.payload, "reservation_commit_ids", [fixtureId(1999)]) } },
    { name: "资源错误", edits: { intent: (draft: Extract<FactDraft, { event_type: JournalEventType.SendIntent }>) => Reflect.set(draft.payload, "resources", []) } },
    { name: "快照错误", edits: { intent: (draft: Extract<FactDraft, { event_type: JournalEventType.SendIntent }>) => Reflect.set(draft.payload.snapshot_refs, "layout_hash", "0".repeat(64)) } },
    { name: "登记原实例错误", edits: { registration: (draft: Extract<FactDraft, { event_type: JournalEventType.ProtocolRegistered }>) => Reflect.set(draft.payload, "originating_service_instance_id", fixtureId(1999)) } },
    { name: "观测通信代次错误", edits: { observation: (draft: Extract<FactDraft, { event_type: JournalEventType.DeviceObservation }>) => Reflect.set(draft.payload, "observed_communication_generation", fixtureId(1999)) } },
    { name: "UNKNOWN", edits: { observation: (draft: Extract<FactDraft, { event_type: JournalEventType.DeviceObservation }>) => {
      if (draft.payload.observation.kind !== ObservationKind.Terminal) throw new Error("Terminal unavailable.");
      Reflect.set(draft.payload.observation.result, "result_code", TerminalCode.Unknown); Reflect.set(draft.payload.observation.result, "effect", Effect.Unknown);
    } } },
  ])("$name 时只使用原私存事实并保留预留", async ({ edits }) => {
    const state = await reserved(), saved = await evidence(state, edits), before = views(state), bytes = Buffer.from(state.files.bytes);
    expect((await state.writer.commit(settlement(state, saved))).status).toBe(WriteStatus.Rejected); expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes);
  });
  it.each([true, false])("原预留的可选原生编号与事实绑定（匹配=%s）", async matched => {
    const state = await setup(), reserve = { ...state.reserve, correlation: { ...state.reserve.correlation,
      communication_generation: binding.communication_generation, pico_request_id: matched ? binding.pico_request_id : binding.pico_request_id + 1 } };
    expect((await state.writer.commit(reserve)).status).toBe(WriteStatus.Durable);
    const draft = settlement(state, await evidence(state)), before = views(state), bytes = Buffer.from(state.files.bytes);
    expect((await state.writer.commit(draft)).status).toBe(matched ? WriteStatus.Durable : WriteStatus.Rejected);
    if (!matched) {
      expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes);
      const source = replay(bytes), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = draft;
      const encoded = state.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
        prev_record_hash: boundary.record_hash, event_id: fixtureId(1910), service_instance_id: binding.service_instance_id,
        segment_id: segment, recorded_at: "1970-01-01T00:00:02.000Z" });
      expect(() => source.consumeLine(encoded.bytes, segment)).toThrow("Valve effect does not match"); expect(source.status().last_verified_boundary).toEqual(boundary);
      expect(source.readTask(state.input.task.entity_id)).toEqual(before[0]); expect(source.readDevice(state.input.device.entity_id)).toEqual(before[1]);
    }
  });
  it("意图早于预留时不能借用旧成功事实", async () => {
    const state = await setup(), saved = await evidence(state); expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable);
    const before = views(state), bytes = Buffer.from(state.files.bytes); expect((await state.writer.commit(settlement(state, saved))).status).toBe(WriteStatus.Rejected);
    expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes);
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步前任务设备保持旧值，随后一起发布", async phase => {
    const state = await setup(); let draft = state.reserve;
    if (phase === EffectCommitPhase.Settle) { expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable); draft = settlement(state, await evidence(state)); }
    const before = views(state), entered = gate(), released = gate(); state.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = state.writer.commit(draft);
    try { await entered.promise; expect(views(state)).toEqual(before); released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      expect(views(state).slice(0, 2)).toEqual(draft.changes.map(change => change.replacement)); expect(views(state).slice(2)).toEqual(before.slice(2)); }
    finally { released.release(); }
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留原两实体", async phase => {
    const state = await setup(); let draft = state.reserve;
    if (phase === EffectCommitPhase.Settle) { expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable); draft = settlement(state, await evidence(state)); }
    const before = views(state); state.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null,
      message: "Injected valve sync failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await state.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(views(state)).toEqual(before);
  });
  it("合法哈希的输出篡改被写入器及重放拒绝并保留两实体", async () => {
    const state = await reserved(), draft = settlement(state, await evidence(state)), forged = structuredClone(draft), before = views(state), bytes = Buffer.from(state.files.bytes);
    Reflect.set(forged.changes[1].replacement.value.liquid_path.valve.output_us, "value", 1600);
    expect((await state.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes);
    const source = replay(bytes), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = forged;
    const encoded = state.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
      prev_record_hash: boundary.record_hash, event_id: fixtureId(1900), service_instance_id: binding.service_instance_id,
      segment_id: segment, recorded_at: "1970-01-01T00:00:02.000Z" });
    expect(() => source.consumeLine(encoded.bytes, segment)).toThrow("Valve effect does not match"); expect(source.status().last_verified_boundary).toEqual(boundary);
    expect(source.readTask(state.input.task.entity_id)).toEqual(before[0]); expect(source.readDevice(state.input.device.entity_id)).toEqual(before[1]);
  });
  it("阀基值交接后仍能重算，正式恢复中断任务并保留原预留", async () => {
    const state = await reserved(), draft = settlement(state, await evidence(state)), original = Buffer.from(state.files.bytes);
    const check = replay(original), boundary = check.status().last_verified_boundary!;
    const copied = SimulationJournalReplay.claimRecoveryState(check.sealForRecovery(), 2, boundary, fixtureId(1801));
    const prepared = copied.business.prepare(snapshotBusinessCommit(draft, true)); expect(prepared.status).toBe(BusinessCommitPreparationStatus.Ready);
    if (prepared.status !== BusinessCommitPreparationStatus.Ready) throw new Error("Copied valve baseline unavailable.");
    prepared.publish({ event_id: fixtureId(1802), record_seq: boundary.record_seq + 1, record_hash: "a".repeat(64), segment_id: fixtureId(1801), storage_epoch: 2 });
    expect(copied.business.readTask(state.input.task.entity_id)).toEqual(draft.changes[0].replacement);
    expect(check.readTask(state.input.task.entity_id)).toEqual(state.writer.readTask(state.input.task.entity_id));
    expect(check.readDevice(state.input.device.entity_id)).toEqual(state.writer.readDevice(state.input.device.entity_id));
    const source = replay(original).sealForRecovery(), files = new MemoryJournalFiles();
    const writer = new JournalWriter({ files, handle: files.handle, codec: state.codec, service_instance_id: fixtureId(1901), segment_id: fixtureId(1902),
      initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, enable_simulation_commits: true, recovery_source: source });
    expect((await writer.commitRecovery({ recovery_event_id: fixtureId(1903), commit_id: fixtureId(1904), operation_id: fixtureId(1905), now_ms: 2000 })).status).toBe(WriteStatus.Durable);
    expect(writer.readTask(state.input.task.entity_id)?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: state.correlation.operation_id } });
    expect(writer.readDevice(state.input.device.entity_id)?.value.unresolved_effects).toContain(state.correlation.operation_id);
    const before = [writer.readTask(state.input.task.entity_id), writer.readDevice(state.input.device.entity_id)], recovered = Buffer.from(files.bytes);
    expect((await writer.commit(draft)).status).toBe(WriteStatus.Rejected);
    expect([writer.readTask(state.input.task.entity_id), writer.readDevice(state.input.device.entity_id)]).toEqual(before); expect(files.bytes).toEqual(recovered);
    expect(state.files.bytes).toEqual(original);
  });
});
