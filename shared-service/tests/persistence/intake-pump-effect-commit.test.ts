import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import { createInitialRuntimeBundle } from "../../src/infrastructure/runtime/initial-runtime-bundle.js";
import { RuntimeLabCatalog } from "../../src/infrastructure/runtime/runtime-lab-catalog.js";
import { initialSourceInventory } from "../../src/domain/lab-source-validation.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import type { DurableReceipt, FactDraft } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationIntakePumpDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationIntakePumpDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakePumpEffectDraft, type SavedPumpObservation } from "../../src/application/tasks/primitives/index.js";
import { WaterIntakePumpReservation } from "../../src/application/tasks/transfer/water/index.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { createWaterIntakePumpContext } from "../fixtures/water-intake-pump.js";
import { createWaterPumpObservation, waterPumpBinding as binding } from "../fixtures/water-pump.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";

const segment = fixtureId(1800), hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex");
async function setup() {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec(), raw = createWaterIntakePumpContext(), path = raw.device.value.liquid_path;
  if (path.knowledge !== StateCertainty.Known) throw new Error("Known fixture required.");
  const device = { ...raw.device, version: 1, value: { ...raw.device.value, liquid_path: { ...path,
    syringe_contents: { ...path.syringe_contents, basis: raw.inventories[0]!.value.basis!, evidence_ids: [fixtureId(205)] },
    valve: { ...path.valve, output_us: { ...path.valve.output_us, basis: raw.inventories[0]!.value.basis!, evidence_ids: [fixtureId(205)] } },
    evidence_ids: [fixtureId(205)], skip_basis: null, last_completed_action: null } } };
  const inventory = raw.inventories.find(entry => entry.entity_id === fixtureId(43))!;
  Reflect.set(inventory.value, "remaining", { numerator: "10000", denominator: "3" }); Reflect.set(inventory.value, "reserved", { numerator: "2", denominator: "3" });
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, service_instance_id: binding.service_instance_id, segment_id: segment,
    initial_offset: 0, last_durable_boundary: null, storage_epoch: 1, enable_simulation_commits: true });
  const task = { ...raw.task, version: 1, value: { ...raw.task.value, task_version: 1, progress_seq: 0 } };
  const input = await seedWaterPosition(writer, { ...raw, task, device }), reservation = WaterIntakePumpReservation.create(input), unit = reservation.unit;
  const correlation = { task_id: input.task.entity_id, action_id: unit.next_progress.action_id, unit_id: unit.unit_id, operation_id: unit.operation_id };
  return { input, files, codec, writer, reservation, correlation, reserve: intakePumpEffectDraft(reservation.reservation, randomUUID(), correlation, input.now_ms) };
}
type Scenario = Awaited<ReturnType<typeof setup>>;
function current(env: Scenario) {
  return { task: env.writer.readTask(env.input.task.entity_id)!, device: env.writer.readDevice(env.input.device.entity_id)!, inventory: env.writer.readInventory(fixtureId(43))!, now_ms: 4000 };
}
function views(env: Scenario) { return { ...current(env), inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!) }; }
function settlement(env: Scenario, saved: SavedPumpObservation) {
  return intakePumpEffectDraft(env.reservation.settle(current(env), binding, saved, fixtureId(4200)), fixtureId(4200), env.correlation, 4000);
}
type FactEvent = JournalEventType.SendIntent | JournalEventType.ProtocolRegistered | JournalEventType.DeviceObservation;
type Edits = Readonly<{ registered?: boolean; order?: readonly FactEvent[]; intent?: (draft: Extract<FactDraft, { event_type: JournalEventType.SendIntent }>) => void;
  observation?: (draft: Extract<FactDraft, { event_type: JournalEventType.DeviceObservation }>) => void }>;
async function evidence(env: Scenario, edits: Edits = {}): Promise<SavedPumpObservation> {
  const good = createWaterPumpObservation(env.reservation), { event_id: _event, ...payload } = structuredClone(good.fact), snapshot = env.input.task.value.snapshot;
  const correlation = { ...env.correlation, communication_generation: binding.communication_generation, pico_request_id: binding.pico_request_id };
  const intent: Extract<FactDraft, { event_type: JournalEventType.SendIntent }> = { event_type: JournalEventType.SendIntent, correlation, payload: {
    operation_id: env.reservation.unit.operation_id, unit_id: env.reservation.unit.unit_id, command: env.reservation.unit.command,
    communication_generation: binding.communication_generation, pico_request_id: binding.pico_request_id, frame: canonicalJson(env.reservation.unit.command),
    resources: env.reservation.resources, member_effects: env.reservation.unit.member_effects, reservation_commit_ids: [env.reserve.commit_id], target_operation_id: null,
    snapshot_refs: { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) } } };
  const { observation: _observation, ...identity } = payload;
  const registration: Extract<FactDraft, { event_type: JournalEventType.ProtocolRegistered }> = { event_type: JournalEventType.ProtocolRegistered, correlation,
    payload: { ...identity, fact_key: `${identity.operation_id}/registered`, evidence_id: fixtureId(4201) } };
  const observed: Extract<FactDraft, { event_type: JournalEventType.DeviceObservation }> = { event_type: JournalEventType.DeviceObservation, correlation, payload };
  edits.intent?.(intent); edits.observation?.(observed);
  const facts = { [JournalEventType.SendIntent]: intent, [JournalEventType.ProtocolRegistered]: registration, [JournalEventType.DeviceObservation]: observed };
  let receipt: DurableReceipt | undefined;
  for (const event of edits.order ?? [JournalEventType.SendIntent, JournalEventType.ProtocolRegistered, JournalEventType.DeviceObservation]) {
    if (event === JournalEventType.ProtocolRegistered && edits.registered === false) continue;
    const recorded = await env.writer.recordFact(facts[event]); if (recorded.status !== WriteStatus.Durable) throw new Error("Fact was not durable.");
    if (event === JournalEventType.DeviceObservation) receipt = recorded.receipt;
  }
  if (!receipt) throw new Error("Observation receipt missing."); return { receipt, fact: { ...good.fact, event_id: receipt.event_id } };
}
function replay(env: Scenario) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), segment);
  return source;
}
function expectReplayReject(env: Scenario, draft: SimulationIntakePumpDraft) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, before = [source.readTask(env.input.task.entity_id), source.readDevice(env.input.device.entity_id), source.readInventory(fixtureId(43))];
  const { event_type, correlation, payload, ...fields } = draft;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
    prev_record_hash: boundary.record_hash, event_id: randomUUID(), service_instance_id: binding.service_instance_id, segment_id: segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect([source.readTask(env.input.task.entity_id), source.readDevice(env.input.device.entity_id), source.readInventory(fixtureId(43))]).toEqual(before);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
async function reserved() { const env = await setup(); expect((await env.writer.commit(env.reserve)).status).toBe(WriteStatus.Durable); return env; }

describe("针筒取液三实体提交与重放", () => {
  it("完整事实链精确结算库存和针筒，保持预算并支持重放及同内容重试", async () => {
    const env = await reserved(), saved = await evidence(env), draft = settlement(env, saved);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    const after = current(env); expect(after.task.value.progress).toMatchObject({ stage: "aspirate", delivered_steps: "0", transfer_progress: { stage: "done", confirmed_steps: "100" } });
    expect(after.task.value.budgets).toEqual(env.input.task.value.budgets);
    expect(after.inventory.value).toMatchObject({ remaining: { numerator: "2500", denominator: "3" }, reserved: { numerator: "2", denominator: "3" } });
    expect(after.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "2500", denominator: "1" });
    expect(after.task.value.progress?.dependency_versions.sources[0]?.inventory_version).toBe(after.inventory.version);
    const source = replay(env); expect(source.readTask(after.task.entity_id)).toEqual(after.task); expect(source.readDevice(after.device.entity_id)).toEqual(after.device); expect(source.readInventory(after.inventory.entity_id)).toEqual(after.inventory);
    const bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
    expect((await env.writer.commit({ ...draft, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected);
  });
  it("正常取液预留和结算同步反映到目录余额、版本及停机检查", async () => {
    const env = await setup(), { writer } = env, snapshot = structuredClone(env.input.task.value.snapshot);
    const sources = snapshot.sources.filter(s => s.kind === SourceContainerKind.Fixed).map(s => ({ ...s }));
    const initialHash = "1".repeat(64);
    const layout = { ...createInitialRuntimeBundle().layout, fixed_source_bindings: { ...snapshot.bindings } };
    const catalog = new RuntimeLabCatalog({ drugs: { rows: [], hash: initialHash }, batches: { rows: [], hash: initialHash },
      layout: { record: layout, required_waste_ids: [], hash: initialHash },
      sources: { rows: sources, hash: initialHash }, inventory: { rows: sources.map(s => initialSourceInventory(s.source_id)), hash: initialHash } },
      () => writer.readLabCatalog(), { readInventory: id => writer.peekInventory(id), revision: () => writer.inventoryRevision });
    const source_id = fixtureId(43);
    const row = () => catalog.read().inventory.rows.find(s => s.source_id === source_id)!;
    const before = row();
    expect((await writer.commit(env.reserve)).status).toBe(WriteStatus.Durable);
    expect(writer.unsettledInventoryIds()).toContain(source_id);
    expect(row().version).toBe(before.version + 1);
    expect(row().reserved).toEqual(writer.peekInventory(source_id)!.value.reserved);
    expect((await writer.commit(settlement(env, await evidence(env)))).status).toBe(WriteStatus.Durable);
    expect(row().remaining).toEqual({ numerator: "2500", denominator: "3" });
    expect(row().evidence_ids).toEqual(replay(env).readInventory(source_id)!.value.evidence_ids);
  });
  it("闭合契约固定三实体、事实数量及具体操作", async () => {
    const env = await setup(), validate = createValidator(SimulationIntakePumpDraftSchema);
    expect(validate(env.reserve).valid).toBe(true);
    for (const copy of [{ ...env.reserve, changes: env.reserve.changes.slice(0, 2) }, { ...env.reserve, payload: { ...env.reserve.payload, extra: true } },
      { ...env.reserve, input_event_ids: [randomUUID()] }]) expect(validate(copy).valid).toBe(false);
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 刷盘后才一起发布三实体", async phase => {
    const env = await setup(); let draft = env.reserve;
    if (phase === EffectCommitPhase.Settle) { expect((await env.writer.commit(env.reserve)).status).toBe(WriteStatus.Durable); draft = settlement(env, await evidence(env)); }
    const before = views(env), entered = gate(), released = gate(); env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.commit(draft);
    try { await entered.promise; expect(views(env)).toEqual(before); released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      const after = current(env); expect([after.task, after.device, after.inventory]).toEqual(draft.changes.map(change => change.replacement)); }
    finally { released.release(); }
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留此前三实体", async phase => {
    const env = await setup(); let draft = env.reserve;
    if (phase === EffectCommitPhase.Settle) { expect((await env.writer.commit(env.reserve)).status).toBe(WriteStatus.Durable); draft = settlement(env, await evidence(env)); }
    const before = views(env); env.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null, message: "Injected failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
  });
  it("核对实体版本和依赖，拒绝冲突时保留原状态", async () => {
    const env = await setup(), before = views(env), bytes = Buffer.from(env.files.bytes);
    const forged = structuredClone(env.reserve); Reflect.set(forged.changes[2], "expected_version", forged.changes[2].expected_version + 1);
    expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expectReplayReject(env, forged); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    expect((await env.writer.commit(env.reserve)).status).toBe(WriteStatus.Durable); const draft = settlement(env, await evidence(env)), reservedState = views(env), reservedBytes = Buffer.from(env.files.bytes);
    const edits = [
        (copy: SimulationIntakePumpDraft) => Reflect.set(copy.changes[0], "expected_version", copy.changes[0].expected_version + 1),
        (copy: SimulationIntakePumpDraft) => Reflect.set(copy.changes[0].replacement, "version", copy.changes[0].replacement.version + 1)
      ];
    for (const edit of edits) { const copy = structuredClone(draft); edit(copy); expect((await env.writer.commit(copy)).status).toBe(WriteStatus.Rejected); expectReplayReject(env, copy); }
    expect(views(env)).toEqual(reservedState); expect(env.files.bytes).toEqual(reservedBytes);
  });
  it.each([
    { name: "缺少登记", edits: { registered: false } },
    { name: "观测早于登记", edits: { order: [JournalEventType.SendIntent, JournalEventType.DeviceObservation, JournalEventType.ProtocolRegistered] as const } },
    { name: "错误预留", edits: { intent: (draft: Extract<FactDraft, { event_type: JournalEventType.SendIntent }>) => Reflect.set(draft.payload, "reservation_commit_ids", [fixtureId(4299)]) } },
    { name: "错误快照", edits: { intent: (draft: Extract<FactDraft, { event_type: JournalEventType.SendIntent }>) => Reflect.set(draft.payload.snapshot_refs, "config_hash", "0".repeat(64)) } },
    { name: "UNKNOWN", edits: { observation: (draft: Extract<FactDraft, { event_type: JournalEventType.DeviceObservation }>) => {
      if (draft.payload.observation.kind !== ObservationKind.Terminal) throw new Error("Terminal missing.");
      Reflect.set(draft.payload.observation.result, "result_code", TerminalCode.Unknown); Reflect.set(draft.payload.observation.result, "effect", Effect.Unknown);
    } } },
  ])("$name 拒绝伪造的完整成功结算", async ({ edits }) => {
    const env = await reserved(), draft = settlement(env, await evidence(env, edits)), before = views(env), bytes = Buffer.from(env.files.bytes);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected); expectReplayReject(env, draft); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  });
  it.each([true, false])("原预留的可选原生编号与事实绑定（匹配=%s）", async matched => {
    const env = await setup(); env.reserve = { ...env.reserve, correlation: { ...env.correlation, communication_generation: binding.communication_generation,
      pico_request_id: matched ? binding.pico_request_id : binding.pico_request_id + 1 } };
    expect((await env.writer.commit(env.reserve)).status).toBe(WriteStatus.Durable); const draft = settlement(env, await evidence(env)), before = views(env);
    expect((await env.writer.commit(draft)).status).toBe(matched ? WriteStatus.Durable : WriteStatus.Rejected);
    if (!matched) { expect(views(env)).toEqual(before); expectReplayReject(env, draft); }
  });
  it("排队旧预留在前序三实体发布后拒绝", async () => {
    const env = await setup(), original = WaterIntakePumpReservation.create({ ...env.input, execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() } });
    const stale = intakePumpEffectDraft(original.reservation, randomUUID(), { ...env.correlation, unit_id: original.unit.unit_id, operation_id: original.unit.operation_id }, env.input.now_ms);
    const entered = gate(), released = gate(); env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const first = env.writer.commit(env.reserve);
    try { await entered.promise; const queued = env.writer.commit(stale); released.release(); expect((await first).status).toBe(WriteStatus.Durable);
      const before = views(env), bytes = Buffer.from(env.files.bytes); expect((await queued).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); }
    finally { released.release(); }
  });
  it("基值交接可重算，正式恢复保留未决库存并拒绝旧结算", async () => {
    const env = await reserved(), draft = settlement(env, await evidence(env)), check = replay(env), boundary = check.status().last_verified_boundary!;
    const copy = SimulationJournalReplay.takeRecoveryState(check.finalizeForRecovery(), 2, boundary, fixtureId(4300)), prepared = copy.business.prepare(snapshotBusinessCommit(draft, true));
    expect(prepared.status).toBe(BusinessCommitPreparationStatus.Ready); if (prepared.status !== BusinessCommitPreparationStatus.Ready) throw new Error("Copied baseline missing.");
    prepared.publish({ event_id: randomUUID(), record_seq: boundary.record_seq + 1, record_hash: "a".repeat(64), segment_id: fixtureId(4300), storage_epoch: 2 });
    expect(copy.business.readInventory(fixtureId(43))).toEqual(draft.changes[2].replacement); expect(check.readInventory(fixtureId(43))).toEqual(current(env).inventory);
    const recovery = replay(env).finalizeForRecovery(), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec,
      initial_offset: 0, last_durable_boundary: recovery.status().last_verified_boundary, storage_epoch: 2, enable_simulation_commits: true,
      recovery_source: recovery, service_instance_id: fixtureId(4301), segment_id: fixtureId(4302) });
    expect((await writer.commitRecovery({ recovery_event_id: randomUUID(), commit_id: randomUUID(), operation_id: randomUUID(), now_ms: 5000 })).status).toBe(WriteStatus.Durable);
    expect(writer.readTask(env.input.task.entity_id)?.value.status).toBe(TaskStatus.Interrupted);
    expect(writer.readInventory(fixtureId(43))?.value).toMatchObject({ knowledge: StateCertainty.Unknown, remaining: null,
      reserved: current(env).inventory.value.reserved, unresolved_effects: [env.correlation.operation_id], candidate: { remaining: env.input.inventories.find(entry => entry.entity_id === fixtureId(43))!.value.remaining } });
    const before = [writer.readTask(env.input.task.entity_id), writer.readDevice(env.input.device.entity_id), writer.readInventory(fixtureId(43))], bytes = Buffer.from(files.bytes);
    expect((await writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect([writer.readTask(env.input.task.entity_id), writer.readDevice(env.input.device.entity_id), writer.readInventory(fixtureId(43))]).toEqual(before); expect(files.bytes).toEqual(bytes);
  });
});
