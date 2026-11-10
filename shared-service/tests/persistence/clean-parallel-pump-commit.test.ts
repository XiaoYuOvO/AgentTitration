import { describe, expect, it } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import type { SimulationCleanParallelDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { cleanParallelBinding as binding } from "../fixtures/clean-parallel-pump.js";
import { cleanParallelStore as setup, parallelSettlement as settlement, replayParallel as replay, parallelSegment as segment } from "../fixtures/clean-parallel-store.js";
import type { CleanParallelStore } from "../fixtures/clean-parallel-store.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

function views(env: CleanParallelStore) { const current = env.current(); return [current.task, current.device, current.inventory]; }
async function reserved(fraction = false, independent = false) {
  const env = await setup(fraction, independent); expect((await env.writer.commit(env.reserve)).status).toBe(WriteStatus.Durable); return env;
}
function clean(draft: SimulationCleanParallelDraft) {
  const progress = draft.changes[0].replacement.value.progress;
  if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required."); return progress.clean_progress;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("清洗双泵三实体提交", () => {
  it("串联取液、原期限等待和排液阀，双泵精确结算可重放和同内容重试", async () => {
    const env = await reserved(true), draft = await settlement(env), result = await env.writer.commit(draft);
    expect(result.status).toBe(WriteStatus.Durable); const after = env.current(), [first, second, group] = draft.input_event_ids;
    expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { delivered_steps: "0", pending_unit_id: null,
      clean_progress: { stage: CleanStage.LiftAfter, pending_unit_id: null, deadline_at: null } } });
    expect(after.device.value.resources).toMatchObject({
      SYRINGE: { resource_version: 6, position: { value: 0, evidence_ids: [first] }, board_position: { value: 0, evidence_ids: [first] }, stopped: { value: true } },
      WATER: { resource_version: 4, position: { value: 100000, evidence_ids: [second] }, board_position: { value: 100000, evidence_ids: [second] }, stopped: { value: true } } });
    expect(after.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: PhysicalKnowledge.Known,
      value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null }, evidence_ids: [first] });
    expect(after.device.value.liquid_path.evidence_ids).toEqual(expect.arrayContaining([first, second, group]));
    expect(after.inventory.value).toMatchObject({ remaining: { numerator: "1", denominator: "3" }, reserved: { numerator: "1", denominator: "3" }, evidence_ids: expect.arrayContaining([second]) });
    expect(after.task.value.progress?.dependency_versions).toMatchObject({ device_state_version: after.device.value.device_state_version,
      resource_versions: { SYRINGE: 6, WATER: 4 }, sources: [{ inventory_id: after.inventory.entity_id, inventory_version: after.inventory.version }] });
    expect(after.task.value.budgets).toEqual(env.input.task.value.budgets);
    const source = replay(env); expect(source.readTask(after.task.entity_id)).toEqual(after.task); expect(source.readDevice(after.device.entity_id)).toEqual(after.device);
    for (const inventory of env.inventories()) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
    const bytes = Buffer.from(env.files.bytes), repeated = await env.writer.commit(draft);
    expect(repeated.status).toBe(WriteStatus.AlreadyCommitted); if (repeated.status === WriteStatus.AlreadyCommitted && result.status === WriteStatus.Durable) expect(repeated.receipt).toEqual(result.receipt);
    expect(env.files.bytes).toEqual(bytes);
    expect((await env.writer.commit({ ...draft, commit_id: fixtureId(5160) })).status).toBe(WriteStatus.Rejected); expect(env.files.bytes).toEqual(bytes);
  });
  it("独立 WATER 来源保留清洗库存及两份来源依赖，原基值可完整重放", async () => {
    const env = await reserved(false, true), before = env.writer.readInventory(fixtureId(43)), draft = await settlement(env);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable); const after = env.current();
    expect(after.inventory.value).toMatchObject({ source_id: fixtureId(44), remaining: { numerator: "98250000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
    expect(env.writer.readInventory(fixtureId(43))).toEqual(before); expect(before?.value.remaining).toEqual({ numerator: "95000000", denominator: "1" });
    expect(after.task.value.progress?.dependency_versions.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ source_id: fixtureId(43), inventory_version: before?.version }),
      expect.objectContaining({ source_id: fixtureId(44), inventory_version: after.inventory.version })]));
    const source = replay(env); expect(source.readTask(after.task.entity_id)).toEqual(after.task); expect(source.readInventory(fixtureId(43))).toEqual(before);
    expect(source.readInventory(fixtureId(44))).toEqual(after.inventory);
  });
  it.each(["库存", "抬针"])("篡改%s拒绝且不追加日志", async field => {
    const env = await reserved(), draft = structuredClone(await settlement(env)), before = views(env), bytes = Buffer.from(env.files.bytes);
    if (field === "库存") Reflect.set(draft.changes[2].replacement.value, "remaining", { numerator: "1", denominator: "1" });
    if (field === "抬针") Reflect.set(clean(draft), "stage", CleanStage.DispenseValve);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  });
  it("预留库存占用须与当前私存重算相同", async () => {
    const env = await setup(), draft = structuredClone(env.reserve), before = views(env), bytes = Buffer.from(env.files.bytes);
    Reflect.set(draft.changes[2].replacement.value, "reserved", { numerator: "1750001", denominator: "1" });
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  });
  it.each([{ label: "登记", registered: false, member: true }, { label: "成员观测", registered: true, member: false }])("缺少$label 时保留预留", async ({ registered, member }) => {
    const env = await reserved(), draft = await settlement(env, registered, member), before = views(env), bytes = Buffer.from(env.files.bytes);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  });
  it("合法哈希的抬针篡改被重放拒绝，保留原有效前缀", async () => {
    const env = await reserved(), draft = structuredClone(await settlement(env)), source = replay(env), boundary = source.status().last_verified_boundary;
    if (!boundary) throw new Error("Boundary required."); Reflect.set(clean(draft), "stage", CleanStage.DispenseValve);
    const { event_type, correlation, payload, ...fields } = draft;
    const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
      prev_record_hash: boundary.record_hash, event_id: fixtureId(5161), service_instance_id: binding.service_instance_id, segment_id: segment, recorded_at: "1970-01-01T00:00:07.000Z" });
    expect(() => source.consumeLine(encoded.bytes, segment)).toThrow("Clean parallel effect does not match"); expect(source.status().last_verified_boundary).toEqual(boundary);
    expect(source.readTask(env.input.task.entity_id)).toEqual(env.current().task); expect(source.readInventory(env.current().inventory.entity_id)).toEqual(env.current().inventory);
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
      message: "Injected clean parallel failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
  });
  it("独立来源基值交接后可重算，副本发布保持源状态独立", async () => {
    const env = await reserved(false, true), draft = await settlement(env), source = replay(env), boundary = source.status().last_verified_boundary;
    if (!boundary) throw new Error("Boundary required.");
    const before = views(env), copy = SimulationJournalReplay.claimRecoveryState(source.sealForRecovery(), 2, boundary, fixtureId(5162));
    const prepared = copy.business.prepare(snapshotBusinessCommit(draft, true)); expect(prepared.status).toBe(BusinessCommitPreparationStatus.Ready);
    if (prepared.status !== BusinessCommitPreparationStatus.Ready) throw new Error("Copied baseline required.");
    prepared.publish({ event_id: fixtureId(5163), record_seq: boundary.record_seq + 1, record_hash: "a".repeat(64), segment_id: fixtureId(5162), storage_epoch: 2 });
    expect(copy.business.readTask(env.input.task.entity_id)).toEqual(draft.changes[0].replacement); expect(copy.business.readInventory(env.current().inventory.entity_id)).toEqual(draft.changes[2].replacement);
    expect([source.readTask(env.input.task.entity_id), source.readDevice(env.input.device.entity_id), source.readInventory(env.current().inventory.entity_id)]).toEqual(before);
  });
  it("正式恢复保留双泵占用和 WATER 未决影响，拒绝旧成功草稿", async () => {
    const env = await reserved(false, true), draft = await settlement(env), original = Buffer.from(env.files.bytes), source = replay(env).sealForRecovery(), files = new MemoryJournalFiles();
    const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
      storage_epoch: 2, service_instance_id: fixtureId(5164), segment_id: fixtureId(5165), enable_simulation_commits: true, recovery_source: source });
    const cleanBefore = env.writer.readInventory(fixtureId(43));
    expect((await writer.commitRecovery({ recovery_event_id: fixtureId(5166), commit_id: fixtureId(5167), operation_id: fixtureId(5168), now_ms: 8000 })).status).toBe(WriteStatus.Durable);
    expect(writer.readTask(env.input.task.entity_id)?.value).toMatchObject({ status: TaskStatus.Interrupted, inflight_unit: { operation_id: env.correlation.operation_id } });
    expect(writer.readDevice(env.input.device.entity_id)?.value).toMatchObject({ resources: { SYRINGE: { position: { knowledge: PhysicalKnowledge.Unknown } },
      WATER: { position: { knowledge: PhysicalKnowledge.Unknown } } }, liquid_path: { syringe_contents: { knowledge: PhysicalKnowledge.Unknown } }, unresolved_effects: [env.correlation.operation_id] });
    expect(writer.readInventory(env.current().inventory.entity_id)?.value).toMatchObject({ knowledge: PhysicalKnowledge.Unknown, remaining: null,
      reserved: env.current().inventory.value.reserved, unresolved_effects: [env.correlation.operation_id] });
    expect(writer.readInventory(fixtureId(43))).toEqual(cleanBefore);
    const before = [writer.readTask(env.input.task.entity_id), writer.readDevice(env.input.device.entity_id), writer.readInventory(env.current().inventory.entity_id)], bytes = Buffer.from(files.bytes);
    expect((await writer.commit(draft)).status).toBe(WriteStatus.Rejected);
    expect([writer.readTask(env.input.task.entity_id), writer.readDevice(env.input.device.entity_id), writer.readInventory(env.current().inventory.entity_id)]).toEqual(before);
    expect(files.bytes).toEqual(bytes); expect(env.files.bytes).toEqual(original);
  });
});
