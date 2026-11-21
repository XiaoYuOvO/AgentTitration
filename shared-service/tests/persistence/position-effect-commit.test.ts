import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CleanStage, CleanStrategy, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { createStandaloneCleanPositionContext } from "../fixtures/standalone-clean-position.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferPositionError } from "../../src/application/actions/position-motion.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import type { DurableReceipt, FactDraft } from "../../../contracts/src/journal.js";
import { JournalEventType, LiquidPathEffect, MemberEffectKind } from "../../../contracts/src/journal-schema.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPositionEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { positionEffectDraft } from "../../src/application/tasks/primitives/position-effect-draft.js";
import { waterPositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import type { SavedPositionObservation } from "../../src/application/tasks/transfer/water-position-transition.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createCleanPositionContext } from "../fixtures/clean-position.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { createWaterPositionContext, createWaterPositionObservation, waterPositionBinding as binding } from "../fixtures/water-position.js";

const segment = fixtureId(1800), hash = (input: object) => createHash("sha256").update(canonicalJson(input)).digest("hex");
async function setup(stage = TransferStage.Lift) { return setupPosition(createWaterPositionContext(stage)); }
async function setupPosition(input: ActionContext) {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec();
  const writer = new JournalWriter({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    service_instance_id: binding.service_instance_id, segment_id: segment, enable_simulation_commits: true });
  const context = await seedWaterPosition(writer, input), reservation = waterPositionPolicy.createReservation(context), unit = reservation.unit;
  const correlation = { task_id: context.task.entity_id, action_id: unit.next_progress.action_id, unit_id: unit.unit_id, operation_id: unit.operation_id };
  const reserve = positionEffectDraft(reservation.reservation, fixtureId(1207), correlation, input.now_ms);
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
function settlement(state: Scenario, saved: SavedPositionObservation) {
  return positionEffectDraft(state.reservation.settle(current(state), binding, saved, fixtureId(1208)), fixtureId(1208), state.correlation, 1500);
}
async function reserved(stage = TransferStage.Lift) {
  const state = await setup(stage); expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable); return state;
}
type FactOrderEvent = JournalEventType.SendIntent | JournalEventType.ProtocolRegistered | JournalEventType.DeviceObservation;
type FactEdits = Readonly<{ order?: readonly FactOrderEvent[]; registered?: boolean; intent?: (draft: Extract<FactDraft, { event_type: JournalEventType.SendIntent }>) => void;
  registration?: (draft: Extract<FactDraft, { event_type: JournalEventType.ProtocolRegistered }>) => void;
  observation?: (draft: Extract<FactDraft, { event_type: JournalEventType.DeviceObservation }>) => void }>;
async function evidence(state: Scenario, edits: FactEdits = {}): Promise<SavedPositionObservation> {
  const good = createWaterPositionObservation(state.reservation), { event_id: _event, ...payload } = structuredClone(good.fact);
  const correlation = { ...state.correlation, communication_generation: binding.communication_generation, pico_request_id: binding.pico_request_id };
  const snapshot = state.input.task.value.snapshot;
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
    const saved = await state.writer.recordFact(facts[event]);
    if (saved.status !== WriteStatus.Durable) throw new Error("Fact was not durable.");
    if (event === JournalEventType.DeviceObservation) receipt = saved.receipt;
  }
  if (!receipt) throw new Error("Observation receipt unavailable.");
  return { receipt, fact: { ...good.fact, event_id: receipt.event_id } };
}
function replay(bytes: Buffer, epoch = 2) {
  const rebuilt = new SimulationJournalReplay(epoch);
  for (const line of bytes.toString("utf8").split("\n").slice(0, -1)) rebuilt.consumeLine(Buffer.from(`${line}\n`), segment);
  return rebuilt;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("定位两实体提交的私存重算与重放", () => {
  it.each([TransferStage.Lift, TransferStage.Move])("%s 提交完整预留和成功，重放恢复基值及去重索引", async stage => {
    const state = await reserved(stage), before = views(state), saved = await evidence(state), draft = settlement(state, saved);
    expect((await state.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    expect(state.writer.readTask(state.input.task.entity_id)?.value).toMatchObject({ status: TaskStatus.Running, inflight_unit: null, progress_seq: 3 });
    const device = state.writer.readDevice(state.input.device.entity_id)!;
    expect(device.value.liquid_path).toEqual(state.input.device.value.liquid_path);
    expect(device.value.resources.Z.position.value).toBe(0);
    if (stage === TransferStage.Move) expect(device.value.resources.X.position.value).toBe(-39232);
    expect(views(state).slice(2)).toEqual(before.slice(2));
    const rebuilt = replay(state.files.bytes);
    expect([rebuilt.readTask(state.input.task.entity_id), rebuilt.readDevice(state.input.device.entity_id),
      ...state.input.inventories.map(inventory => rebuilt.readInventory(inventory.entity_id))]).toEqual(views(state));
    const boundary = rebuilt.status().last_verified_boundary;
    if (!boundary) throw new Error("Replay boundary unavailable.");
    const forked = SimulationJournalReplay.claimRecoveryState(rebuilt.sealForRecovery(), 2, boundary, fixtureId(1801));
    expect(forked.business.prepare(snapshotBusinessCommit(draft, true))).toMatchObject({ status: WriteStatus.AlreadyCommitted });
    const bytes = Buffer.from(state.files.bytes);
    expect((await state.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted); expect(state.files.bytes).toEqual(bytes);
  }, 30000);
  it("预留基值和完整父进度由私存重算，篡改候选不能写入", async () => {
    const state = await setup(), before = views(state), bytes = Buffer.from(state.files.bytes);
    const changes = [
      (draft: SimulationPositionEffectDraft) => {
        const candidate = draft.changes[1].replacement.value.resources.Z.position.candidate;
        if (!candidate) throw new Error("Candidate unavailable."); Reflect.set(candidate, "value", 999);
      },
      (draft: SimulationPositionEffectDraft) => Reflect.set(draft.changes[0].replacement.value.inflight_unit!, "unit_id", fixtureId(1999)),
      (draft: SimulationPositionEffectDraft) => Reflect.set(draft.changes[0].replacement.value.progress!, "node_index", 99),
      (draft: SimulationPositionEffectDraft) => Reflect.set(draft.changes[1].replacement.value.liquid_path, "version", 99),
    ];
    for (const alter of changes) {
      const forged = structuredClone(state.reserve); alter(forged);
      expect((await state.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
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
  ])("$name 时忽略调用方声称的成功，只使用私存事实", async ({ edits }) => {
    const state = await reserved(), saved = await evidence(state, edits), before = views(state), bytes = Buffer.from(state.files.bytes);
    expect((await state.writer.commit(settlement(state, saved))).status).toBe(WriteStatus.Rejected);
    expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes);
    expect(state.writer.readTask(state.input.task.entity_id)?.value.inflight_unit).not.toBeNull();
  });
  it("意图早于预留时不能借用已有成功事实", async () => {
    const state = await setup(), saved = await evidence(state);
    expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable);
    const before = views(state), bytes = Buffer.from(state.files.bytes);
    expect((await state.writer.commit(settlement(state, saved))).status).toBe(WriteStatus.Rejected);
    expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes);
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步前两实体均保持旧值，随后一起发布", async phase => {
    const state = await setup(); let draft = state.reserve;
    if (phase === EffectCommitPhase.Settle) { expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable); draft = settlement(state, await evidence(state)); }
    const before = views(state), entered = gate(), released = gate();
    state.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = state.writer.commit(draft); await entered.promise; expect(views(state)).toEqual(before);
    released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
    expect(views(state).slice(0, 2)).toEqual(draft.changes.map(change => change.replacement));
    expect(views(state).slice(2)).toEqual(before.slice(2));
  });
  it("结算同步失败保留原预留和实体", async () => {
    const state = await reserved(), draft = settlement(state, await evidence(state)), before = views(state);
    state.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null,
      message: "Injected position sync failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await state.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(views(state)).toEqual(before);
  });
  it("哈希正确但位置被篡改的结算不能重放，保留有效前缀", async () => {
    const state = await reserved(), draft = settlement(state, await evidence(state)), source = replay(state.files.bytes);
    const forged = structuredClone(draft), position = forged.changes[1].replacement.value.resources.Z.position;
    Reflect.set(position, "value", 999);
    const boundary = source.status().last_verified_boundary!;
    const { event_type, correlation, payload, ...fields } = forged;
    const encoded = state.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, {
      record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash, event_id: fixtureId(1900),
      service_instance_id: binding.service_instance_id, segment_id: segment, recorded_at: "1970-01-01T00:00:02.000Z" });
    expect(() => source.consumeLine(encoded.bytes, segment)).toThrow("Position effect does not match");
    expect(source.status().last_verified_boundary).toEqual(boundary);
    expect(source.readTask(state.input.task.entity_id)).toEqual(state.writer.readTask(state.input.task.entity_id));
  });
  it("事实未结算时交接复制运动前基值，恢复仍中断原任务并保留锁定", async () => {
    const state = await reserved(), draft = settlement(state, await evidence(state)), original = Buffer.from(state.files.bytes);
    const check = replay(original), boundary = check.status().last_verified_boundary!;
    const privateState = SimulationJournalReplay.claimRecoveryState(check.sealForRecovery(), 2, boundary, fixtureId(1801));
    expect(privateState.business.prepare(snapshotBusinessCommit(draft, true)).status).toBe(BusinessCommitPreparationStatus.Ready);
    const source = replay(original).sealForRecovery(), files = new MemoryJournalFiles();
    const writer = new JournalWriter({ files, handle: files.handle, codec: state.codec, service_instance_id: fixtureId(1901), segment_id: fixtureId(1902),
      initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, enable_simulation_commits: true, recovery_source: source });
    expect((await writer.commitRecovery({ recovery_event_id: fixtureId(1903), commit_id: fixtureId(1904), operation_id: fixtureId(1905), now_ms: 2000 })).status).toBe(WriteStatus.Durable);
    expect(writer.readTask(state.input.task.entity_id)?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: state.correlation.operation_id } });
    expect(writer.readDevice(state.input.device.entity_id)?.value.unresolved_effects).toContain(state.correlation.operation_id);
    expect((await writer.commit(draft)).status).toBe(WriteStatus.Rejected);
    expect(state.files.bytes).toEqual(original);
    expect(state.input.inventories.map(inventory => writer.readInventory(inventory.entity_id))).toEqual(views(state).slice(2));
  });
});

describe("前置清洗定位的私存重算与重放", () => {
  it.each([
    { stage: CleanStage.Lift, next: CleanStage.Waste, z: 0 },
    { stage: CleanStage.Waste, next: CleanStage.Lower, z: 0 },
    { stage: CleanStage.Lower, next: CleanStage.IntakeValve, z: 209100 },
  ])("$stage 通过事实链提交并完整重放", async ({ stage, next, z }) => {
    const state = await setupPosition(createCleanPositionContext(stage)), inventoryBefore = views(state).slice(2);
    expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable);
    const draft = settlement(state, await evidence(state));
    expect((await state.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    const task = state.writer.readTask(state.input.task.entity_id), device = state.writer.readDevice(state.input.device.entity_id);
    expect(task?.value).toMatchObject({ status: TaskStatus.Running, inflight_unit: null,
      progress: { action: ActionType.Add, pending_unit_id: null, clean_progress: { stage: next, pending_unit_id: null, cycle_index: 0 } } });
    expect(device?.value.resources.Z.position.value).toBe(z);
    expect(device?.value.liquid_path).toEqual(state.input.device.value.liquid_path);
    expect(views(state).slice(2)).toEqual(inventoryBefore);
    const rebuilt = replay(state.files.bytes), boundary = rebuilt.status().last_verified_boundary;
    expect([rebuilt.readTask(state.input.task.entity_id), rebuilt.readDevice(state.input.device.entity_id),
      ...state.input.inventories.map(inventory => rebuilt.readInventory(inventory.entity_id))]).toEqual(views(state));
    if (!boundary) throw new Error("Replay boundary required.");
    const forked = SimulationJournalReplay.claimRecoveryState(rebuilt.sealForRecovery(), 2, boundary, fixtureId(1801));
    expect(forked.business.prepare(snapshotBusinessCommit(draft, true)).status).toBe(WriteStatus.AlreadyCommitted);
    const bytes = Buffer.from(state.files.bytes);
    expect((await state.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted); expect(state.files.bytes).toEqual(bytes);
  });
  it("篡改清洗子阶段及液路依赖时拒绝追加和发布", async () => {
    const state = await setupPosition(createCleanPositionContext(CleanStage.Lift)), before = views(state), bytes = Buffer.from(state.files.bytes);
    for (const changeStage of [true, false]) {
      const forged = structuredClone(state.reserve), parent = forged.changes[0].replacement.value.progress;
      if (parent?.action !== ActionType.Add || !parent.clean_progress) throw new Error("Pre-clean required.");
      if (changeStage) Reflect.set(parent.clean_progress, "stage", CleanStage.IntakeValve);
      else Reflect.set(parent.dependency_versions, "liquid_path_version", 999);
      expect((await state.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
      expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes);
    }
  });
  it("缺少登记时保留清洗预留", async () => {
    const state = await setupPosition(createCleanPositionContext(CleanStage.Lift));
    expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable);
    const saved = await evidence(state, { registered: false }), before = views(state), bytes = Buffer.from(state.files.bytes);
    expect((await state.writer.commit(settlement(state, saved))).status).toBe(WriteStatus.Rejected);
    expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes);
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步前不发布清洗的两实体", async phase => {
    const state = await setupPosition(createCleanPositionContext(CleanStage.Lift)); let draft = state.reserve;
    if (phase === EffectCommitPhase.Settle) {
      expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable); draft = settlement(state, await evidence(state));
    }
    const before = views(state), entered = gate(), released = gate();
    state.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = state.writer.commit(draft); await entered.promise; expect(views(state)).toEqual(before);
    released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
    expect(views(state).slice(0, 2)).toEqual(draft.changes.map(change => change.replacement));
    expect(views(state).slice(2)).toEqual(before.slice(2));
  });
  it("未结算清洗在恢复后中断并保留未知影响", async () => {
    const state = await setupPosition(createCleanPositionContext(CleanStage.Lift));
    expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable);
    const draft = settlement(state, await evidence(state)), original = Buffer.from(state.files.bytes), source = replay(original).sealForRecovery();
    const files = new MemoryJournalFiles(), writer = new JournalWriter({ files, handle: files.handle, codec: state.codec,
      service_instance_id: fixtureId(1901), segment_id: fixtureId(1902), initial_offset: 0,
      last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, enable_simulation_commits: true, recovery_source: source });
    expect((await writer.commitRecovery({ recovery_event_id: fixtureId(1903), commit_id: fixtureId(1904), operation_id: fixtureId(1905), now_ms: 2000 })).status).toBe(WriteStatus.Durable);
    expect(writer.readTask(state.input.task.entity_id)?.value).toMatchObject({ status: TaskStatus.Interrupted,
      progress: { action: ActionType.Add, clean_progress: { stage: CleanStage.Lift, pending_unit_id: state.correlation.unit_id } } });
    expect(writer.readDevice(state.input.device.entity_id)?.value.unresolved_effects).toContain(state.correlation.operation_id);
    expect((await writer.commit(draft)).status).toBe(WriteStatus.Rejected);
    expect(state.files.bytes).toEqual(original);
    expect(state.input.inventories.map(inventory => writer.readInventory(inventory.entity_id))).toEqual(views(state).slice(2));
  });
  it("来源阶段缺少传输子进度时拒绝定位预留", () => {
    const input = createCleanPositionContext(CleanStage.Lift), parent = input.task.value.progress;
    if (parent?.action !== ActionType.Add || parent.completed) throw new Error("Active add required.");
    const nonClean: ActionContext = { ...input, task: { ...input.task, value: { ...input.task.value,
      progress: { ...parent, stage: AddStage.Source, clean_progress: null } } } };
    const before = structuredClone(nonClean);
    expect(() => waterPositionPolicy.createReservation(nonClean)).toThrow(TransferPositionError);
    expect(nonClean.task.value.inflight_unit).toBeNull(); expect(nonClean).toEqual(before);
  });
  it("未支持动作不能建立定位预留", () => {
    expect(() => waterPositionPolicy.createReservation(createActionContext())).toThrowError(expect.objectContaining({ code: WaterPositionErrorCode.InvalidState }));
  });
});

describe("独立清洗定位的私存重算与重放", () => {
  it.each([
    { stage: CleanStage.Lift, next: CleanStage.Waste, z: 0 },
    { stage: CleanStage.Waste, next: CleanStage.Lower, z: 0 },
    { stage: CleanStage.Lower, next: CleanStage.IntakeValve, z: 104550 },
  ])("$stage 保留独立父身份，完成原事实结算并完整重放", async ({ stage, next, z }) => {
    const state = await setupPosition(createStandaloneCleanPositionContext(stage)), before = views(state), unit = state.reservation.unit;
    expect(unit).toMatchObject({ node_id: fixtureId(331), next_progress: { action: ActionType.Clean, stage: next, node_index: 1, pending_unit_id: null },
      member_effects: [{ kind: MemberEffectKind.None, liquid_path_effect: LiquidPathEffect.Preserve }] });
    expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable);
    const pending = state.writer.readTask(state.input.task.entity_id);
    expect(pending?.value).toMatchObject({ inflight_unit: unit, progress: { action: ActionType.Clean, strategy: CleanStrategy.Standalone,
      stage, node_index: 0, pending_unit_id: unit.unit_id, cycle_count: 2, cycle_index: 0 } });
    for (const axis of state.reservation.resources) expect(state.writer.readDevice(state.input.device.entity_id)?.value.resources[axis].position.knowledge).toBe(StateCertainty.Unknown);
    const draft = settlement(state, await evidence(state));
    expect((await state.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    const task = state.writer.readTask(state.input.task.entity_id), device = state.writer.readDevice(state.input.device.entity_id);
    if (!task || !device) throw new Error("Published entities required.");
    expect(task).toMatchObject({ version: 4, value: { task_version: 4, progress_seq: 3, inflight_unit: null,
      progress: { action: ActionType.Clean, strategy: CleanStrategy.Standalone, stage: next, node_index: 1,
        node_id: fixtureId(331), pending_unit_id: null, cycle_count: 2, cycle_index: 0 } } });
    expect(task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(device, []));
    expect(device.value.resources.Z.position.value).toBe(z);
    if (stage === CleanStage.Waste) expect(device.value.resources.X.position.value).toBe(-36253);
    expect(task.value.budgets).toEqual(state.input.task.value.budgets);
    expect(device.value.liquid_path).toEqual(state.input.device.value.liquid_path); expect(views(state).slice(2)).toEqual(before.slice(2));
    const rebuilt = replay(state.files.bytes);
    expect([rebuilt.readTask(task.entity_id), rebuilt.readDevice(device.entity_id),
      ...state.input.inventories.map(inventory => rebuilt.readInventory(inventory.entity_id))]).toEqual(views(state));
    const bytes = Buffer.from(state.files.bytes);
    expect((await state.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted); expect(state.files.bytes).toEqual(bytes);
  });
  it("独立父阶段和单元下一进度篡改时拒绝写入", async () => {
    const state = await setupPosition(createStandaloneCleanPositionContext(CleanStage.Lift)), before = views(state), bytes = Buffer.from(state.files.bytes);
    for (const alterNext of [false, true]) {
      const forged = structuredClone(state.reserve), task = forged.changes[0].replacement.value;
      const progress = alterNext ? task.inflight_unit?.next_progress : task.progress;
      if (progress?.action !== ActionType.Clean) throw new Error("Standalone progress required.");
      Reflect.set(progress, "stage", CleanStage.IntakeValve);
      expect((await state.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
      expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes);
    }
  });
  it.each([false, true])("缺登记或 UNKNOWN（%s）保留原独立清洗预留", async unknown => {
    const state = await setupPosition(createStandaloneCleanPositionContext(CleanStage.Lift));
    expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable);
    const saved = await evidence(state, unknown ? { observation: draft => {
      if (draft.payload.observation.kind !== ObservationKind.Terminal) throw new Error("Terminal required.");
      Reflect.set(draft.payload.observation.result, "result_code", TerminalCode.Unknown); Reflect.set(draft.payload.observation.result, "effect", Effect.Unknown);
    } } : { registered: false });
    const before = views(state), bytes = Buffer.from(state.files.bytes);
    expect((await state.writer.commit(settlement(state, saved))).status).toBe(WriteStatus.Rejected);
    expect(views(state)).toEqual(before); expect(state.files.bytes).toEqual(bytes);
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 刷盘前保持两实体旧值，刷盘后同时发布", async phase => {
    const state = await setupPosition(createStandaloneCleanPositionContext(CleanStage.Lift)); let draft = state.reserve;
    if (phase === EffectCommitPhase.Settle) {
      expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable); draft = settlement(state, await evidence(state));
    }
    const before = views(state), entered = gate(), released = gate();
    state.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = state.writer.commit(draft);
    await Promise.race([entered.promise, pending.then(() => { throw new Error("Expected commit to reach sync."); })]);
    expect(views(state)).toEqual(before); released.release();
    expect((await pending).status).toBe(WriteStatus.Durable);
    expect(views(state).slice(0, 2)).toEqual(draft.changes.map(change => change.replacement)); expect(views(state).slice(2)).toEqual(before.slice(2));
  });
  it("成功结算同步失败时保留独立清洗原预留", async () => {
    const state = await setupPosition(createStandaloneCleanPositionContext(CleanStage.Lift));
    expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable);
    const draft = settlement(state, await evidence(state)), before = views(state);
    state.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null,
      message: "Injected standalone position sync failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await state.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(views(state)).toEqual(before);
  });
  it("未结算恢复保留独立清洗在途和未知影响，并拒绝旧结算", async () => {
    const state = await setupPosition(createStandaloneCleanPositionContext(CleanStage.Lift));
    expect((await state.writer.commit(state.reserve)).status).toBe(WriteStatus.Durable);
    const draft = settlement(state, await evidence(state)), original = Buffer.from(state.files.bytes), source = replay(original).sealForRecovery();
    const files = new MemoryJournalFiles(), writer = new JournalWriter({ files, handle: files.handle, codec: state.codec,
      service_instance_id: fixtureId(1901), segment_id: fixtureId(1902), initial_offset: 0,
      last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, enable_simulation_commits: true, recovery_source: source });
    expect((await writer.commitRecovery({ recovery_event_id: fixtureId(1903), commit_id: fixtureId(1904), operation_id: fixtureId(1905), now_ms: 2000 })).status).toBe(WriteStatus.Durable);
    expect(writer.readTask(state.input.task.entity_id)?.value).toMatchObject({ status: TaskStatus.Interrupted,
      progress: { action: ActionType.Clean, stage: CleanStage.Lift, pending_unit_id: state.correlation.unit_id } });
    expect(writer.readDevice(state.input.device.entity_id)?.value.unresolved_effects).toContain(state.correlation.operation_id);
    expect((await writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect(state.files.bytes).toEqual(original);
    expect(state.input.inventories.map(inventory => writer.readInventory(inventory.entity_id))).toEqual(views(state).slice(2));
  });
});
