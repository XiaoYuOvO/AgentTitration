import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddCompletionDraftSchema } from "../../../contracts/src/add-lifecycle-commit.js";
import type { AddCompletionDraft } from "../../../contracts/src/add-lifecycle-commit.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { WriteStatus, WriteOutcome } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { completeAddTaskCommit } from "../../src/application/tasks/transfer/add-completion.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { addCompletionRuntime as setup, completionIdentity } from "../fixtures/add-completion.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(inventory => env.writer.readInventory(inventory.entity_id)) }; }
function completion(env: Runtime) { const input = env.current(); return completeAddTaskCommit(input, completionIdentity(input)); }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2); for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } return source;
}
function encoded(env: Runtime, source: SimulationJournalReplay, draft: AddCompletionDraft, event_id = draft.payload.completion_event_id) {
  const boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = draft;
  return env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id, service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
}
function rejectReplay(env: Runtime, draft: AddCompletionDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, record = encoded(env, source, draft);
  expect(() => source.consumeLine(record.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("添加父动作完成提交", () => {
  it.each([0, 1, 2])("Worker 完成 %s 次后置清洗后零发送结束任务并重放", async cycles => {
    const env = await setup(cycles), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), draft = completion(env), result = await env.writer.commit(draft); expect(result.status).toBe(WriteStatus.Durable);
      if (result.status !== WriteStatus.Durable) throw new Error("Completion required.");
      expect(result.receipt.event_id).toBe(draft.payload.completion_event_id);
      const after = views(env); expect(after.task.value).toMatchObject({ status: TaskStatus.Succeeded, progress: { action: ActionType.Add, stage: AddStage.Done, completed: true, delivered_steps: "100" } });
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents); expect(after.device.value.liquid_path.last_source).toEqual(cycles > 0 ? null : before.device.value.liquid_path.last_source);
      expect(after.device.value.liquid_path.last_completed_action).toMatchObject({ action: ActionType.Add, event_id: result.receipt.event_id });
      expect(after.device.value.liquid_path.invalidated_by).toEqual(cycles > 0 ? null : before.device.value.liquid_path.invalidated_by);
      expect(after.task.value.progress?.dependency_versions.sources).toEqual(before.task.value.progress!.dependency_versions.sources); expect(submit).not.toHaveBeenCalled();
      const saved = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!);
      expect(saved.event_type).toBe(JournalEventType.AddLifecycleCommitted); expect(saved.event_id).toBe(saved.payload.completion_event_id); expect(saved.payload.action_result.progress).toEqual(after.task.value.progress);
      const bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted);
      expect((await env.writer.commit({ ...draft, commit_id: randomUUID(), correlation: { ...draft.correlation, operation_id: randomUUID() } })).status).toBe(WriteStatus.Rejected);
      expect(env.files.bytes).toEqual(bytes); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it("完成添加后交接下一等待，任务仍运行且日志保留完整动作结果", async () => {
    const env = await setup(0, true);
    try { const draft = completion(env); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
      expect(env.current().task.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null, finished_at: null });
      expect(draft.payload.action_result.progress).toMatchObject({ action: ActionType.Add, completed: true, action_index: 0 }); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("同步前两实体保持原值，同步后原子发布并拒绝排队旧候选", async () => {
    const env = await setup(), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try { const before = views(env), first = completion(env), stale = completion(env); env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = env.writer.commit(first); await Promise.race([entered.promise, pending.then(result => { throw new Error(`Completion sync unavailable: ${JSON.stringify(result)}`); })]);
      const queued = env.writer.commit(stale); expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release();
      expect((await pending).status).toBe(WriteStatus.Durable); expect((await queued).status).toBe(WriteStatus.Rejected);
      expect(env.current().task).toEqual(first.changes[0].replacement); expect(env.current().device).toEqual(first.changes[1].replacement); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("预算、来源、动作结果、完成动作、任务推进及事件篡改拒绝私存和合法哈希重放", async () => {
    const env = await setup(1), validate = createValidator(AddCompletionDraftSchema, true), cases: { draft: AddCompletionDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [];
    try {
      const draft = completion(env);
      const edits = [(value: AddCompletionDraft) => Reflect.set(value.changes[0].replacement.value.budgets[0]!, "used_steps", "99"),
        (value: AddCompletionDraft) => Reflect.set(value.payload.action_result.progress.dependency_versions.sources[0]!, "source_version", 999),
        (value: AddCompletionDraft) => Reflect.set(value.payload.action_result.progress, "delivered_steps", "99"),
        (value: AddCompletionDraft) => Reflect.set(value.changes[1].replacement.value.liquid_path.last_completed_action!, "action", ActionType.Water),
        (value: AddCompletionDraft) => Reflect.set(value.changes[0].replacement.value, "status", TaskStatus.Running),
        (value: AddCompletionDraft) => Reflect.set(value.payload, "completion_event_id", randomUUID())];
      for (const edit of edits) {
        await env.command({ operation: NativeOperation.Ping, params: {} }); const forged = structuredClone(draft); expect(edit(forged)).toBe(true); expect(validate(forged).valid).toBe(true);
        const current = views(env), bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
        expect(views(env)).toEqual(current); expect(env.files.bytes).toEqual(bytes); cases.push({ draft: forged, bytes, current });
      }
      expect(cases).toHaveLength(6); const before = views(env), bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current);
      const source = replay(env, bytes, before); expect(() => encoded(env, source, draft, randomUUID())).toThrow(); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it("同步失败保留未完成父添加、原液路及已用预算", async () => {
    const env = await setup();
    try { const before = views(env); env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected add completion failure.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(completion(env))).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before); expect(env.writer.status().fault).not.toBeNull();
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复中断未完成添加，保留预算并拒绝旧完成", async () => {
    const env = await setup(1);
    try { const before = views(env), draft = completion(env), source = replay(env), files = new MemoryJournalFiles();
      const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
        storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value.status).toBe(TaskStatus.Interrupted); expect(task?.value.budgets).toEqual(before.task.value.budgets);
      expect((await writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
