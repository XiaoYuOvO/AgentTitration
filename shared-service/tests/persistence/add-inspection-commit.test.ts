import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { AddInspectionDraftSchema } from "../../../contracts/src/add-lifecycle-commit.js";
import type { AddInspectionDraft } from "../../../contracts/src/add-lifecycle-commit.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { prepareAddInspectionCommit, prepareAddIntakeCommit } from "../../src/application/tasks/transfer/add/index.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { addInspectionIdentity, createAddInspectionInput, createAddInspectionStore, nonemptyInspection } from "../fixtures/add-inspection.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Environment = Awaited<ReturnType<typeof createAddInspectionStore>>;
function views(env: Environment) { return { ...env.current(), facts: [] }; }
function draft(env: Environment) { return prepareAddInspectionCommit(env.current(), addInspectionIdentity()); }
function records(env: Environment) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function replay(env: Environment) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  const current = env.current(); expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory); return source;
}
function rejectReplay(env: Environment, candidate: AddInspectionDraft) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, before = views(env), { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.instance, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("添加启动检查提交与重放", () => {
  it.each([false, true])("从 Accepted 原子启动，零发送并重放（跳过清洗=%s）", async skip => {
    const env = await createAddInspectionStore(createAddInspectionInput(skip)), before = views(env), candidate = draft(env);
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
    const stored = records(env).at(-1).payload.changes[0];
    expect(stored).toMatchObject({ entity_id: before.task.entity_id, expected_version: before.task.version });
    expect(stored.edits.length).toBeGreaterThan(0);
    expect(stored).not.toHaveProperty("replacement");
    expect(stored.edits.map(([path]: [string[]]) => path[0])).not.toContain("snapshot");
    const after = views(env); expect(after.task.value).toMatchObject({ status: TaskStatus.Running, progress: { stage: skip ? AddStage.Source : AddStage.PreClean } });
    expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
    expect(records(env).some(record => record.event_type === JournalEventType.SendIntent)).toBe(false); replay(env);
    const bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
    if (skip) {
      const current = env.current(), next = prepareAddIntakeCommit(current, { commit_id: randomUUID(), operation_id: randomUUID(),
        parent_node_id: candidate.payload.parent_node_id, transfer_node_id: randomUUID(), correlation: {} });
      expect((await env.writer.commit(next)).status).toBe(WriteStatus.Durable); expect(env.current().task.value.progress).toMatchObject({ stage: AddStage.Source, transfer_progress: { stage: TransferStage.Lift } }); replay(env);
    }
  });
  it.each([false, true])("暂停原子保存并保持物理状态（锁定=%s）", async locked => {
    const base = locked ? createAddInspectionInput() : nonemptyInspection();
    const input = locked ? { ...base, device: { ...base.device, value: { ...base.device.value, unresolved_effects: [randomUUID()] } } } : base;
    const env = await createAddInspectionStore(input), before = views(env);
    expect((await env.writer.commit(draft(env))).status).toBe(WriteStatus.Durable);
    const after = views(env); expect(after.task.value).toMatchObject({ status: TaskStatus.Paused, progress: { stage: AddStage.Inspect },
      pause: { locked, reason: locked ? PauseReason.DeviceUnknown : PauseReason.PreconditionFailed } });
    expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets); replay(env);
  });
  it("同步前保持 Accepted，两个旧候选排队时仅首个发布", async () => {
    const env = await createAddInspectionStore(), before = views(env), first = draft(env), second = draft(env), entered = gate(), released = gate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; }; const pending = env.writer.commit(first);
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Inspection did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); const queued = env.writer.commit(second); released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      const after = views(env), bytes = Buffer.from(env.files.bytes); expect((await queued).status).toBe(WriteStatus.Rejected);
      expect(views(env)).toEqual(after); expect(env.files.bytes).toEqual(bytes); replay(env);
    } finally { released.release(); await pending; }
  });
  it("同步失败保留原启动状态并冻结后续写入", async () => {
    const env = await createAddInspectionStore(), before = views(env), candidate = draft(env);
    env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected add inspection failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
    expect((await env.writer.commit({ ...candidate, commit_id: randomUUID() })).status).toBe(WriteStatus.StorageFault);
    expect(views(env)).toEqual(before); expect(records(env).some(record => record.event_type === JournalEventType.SendIntent)).toBe(false);
  });
  it("核对实体版本和依赖，拒绝冲突时保留原状态", async () => {
    const env = await createAddInspectionStore(), candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
    for (const edit of [
        (copy: AddInspectionDraft) => Reflect.set(copy.changes[0], "expected_version", copy.changes[0].expected_version + 1),
        (copy: AddInspectionDraft) => Reflect.set(copy.changes[0].replacement, "version", copy.changes[0].replacement.version + 1),
        (copy: AddInspectionDraft) => Reflect.set(copy.payload, "expected_device_version", copy.payload.expected_device_version + 1)
      ]) {
      const altered = structuredClone(candidate); edit(altered); expect(createValidator(AddInspectionDraftSchema)(altered).valid).toBe(true);
      expect((await env.writer.commit(altered)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, altered);
    }
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
  });
  it("正式恢复中断 Accepted 任务后拒绝旧检查候选", async () => {
    const env = await createAddInspectionStore(), stale = draft(env), source = replay(env), files = new MemoryJournalFiles();
    const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
      storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
    expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.input.now_ms })).status).toBe(WriteStatus.Durable);
    const task = writer.readTask(env.input.task.entity_id), device = writer.readDevice(env.input.device.entity_id), bytes = Buffer.from(files.bytes);
    expect(task?.value.status).toBe(TaskStatus.Interrupted); expect(device?.value.liquid_path.knowledge).toBe(StateCertainty.Unknown);
    expect((await writer.commit({ ...stale, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected);
    expect(writer.readTask(env.input.task.entity_id)).toEqual(task); expect(writer.readDevice(env.input.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
  });
  it("闭合提交拒绝库存字段或原生关联", async () => {
    const env = await createAddInspectionStore(), candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
    for (const altered of [{ ...candidate, payload: { ...candidate.payload, inventory_id: randomUUID() } }, { ...candidate, correlation: { ...candidate.correlation, unit_id: randomUUID() } }]) {
      expect(createValidator(AddInspectionDraftSchema)(altered).valid).toBe(false); expect((await env.writer.commit(altered)).status).toBe(WriteStatus.Rejected);
    }
    expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  });
});
