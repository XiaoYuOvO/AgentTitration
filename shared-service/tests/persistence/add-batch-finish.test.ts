import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { AddBatchFinishCommitSchema, AddLifecycleOperation } from "../../../contracts/src/add-lifecycle-commit.js";
import type { AddBatchFinishCommit } from "../../../contracts/src/add-lifecycle-commit.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { prepareAddBatchFinishCommit } from "../../src/application/tasks/add-lifecycle-draft.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { addBatchFinishRuntime as setup } from "../fixtures/add-batch-finish.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validDraft = createValidator(AddBatchFinishCommitSchema, true);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) }; }
function draft(env: Runtime): AddBatchFinishCommit {
  const input = env.current(), parent = input.task.value.progress;
  if (parent?.action !== ActionType.Add || parent.completed || !parent.transfer_progress) throw new Error("Completed add batch required.");
  return prepareAddBatchFinishCommit(input, { parent_node_id: parent.node_id, transfer_node_id: parent.transfer_progress.node_id,
    clean_node_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} });
}
function progress(candidate: AddBatchFinishCommit) { const value = candidate.changes[0].replacement.value.progress; if (value?.action !== ActionType.Add || value.completed) throw new Error("Post-clean required."); return value; }
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  const current = views(env); expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } return source;
}
function rejectReplay(env: Runtime, candidate: AddBatchFinishCommit) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, before = views(env), { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("添加首次排液批次收尾提交与重放", () => {
  it("独立 Worker 排液抬针后只发布后置清洗进度，零发送并完整重放", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), candidate = draft(env), result = await env.writer.commit(candidate); expect(result.status).toBe(WriteStatus.Durable);
      const after = views(env); expect(after.task.value.progress).toMatchObject({ stage: AddStage.PostClean, completed: false, delivered_steps: "100", batch_steps: "0",
        transfer_progress: null, clean_progress: { cycle_count: 2, cycle_index: 0, node_id: candidate.payload.clean_node_id } });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.task.value.budgets[0]).toMatchObject({ used_steps: "100", reserved_steps: "0" });
      expect(after.task.value.progress?.dependency_versions).toEqual(before.task.value.progress!.dependency_versions);
      expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories); expect(submit).not.toHaveBeenCalled(); replay(env);
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.AlreadyCommitted);
      const bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit({ ...candidate, commit_id: randomUUID(), correlation: { ...candidate.correlation, operation_id: randomUUID() } })).status).toBe(WriteStatus.Rejected);
      expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("同步前原状态可见，同步后发布且排队旧收尾拒绝", async () => {
    const env = await setup(), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), first = draft(env), second = draft(env);
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = env.writer.commit(first); await Promise.race([entered.promise, pending.then(() => { throw new Error("Batch finish did not reach synchronization."); })]);
      const queued = env.writer.commit(second); expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release();
      expect((await pending).status).toBe(WriteStatus.Durable); expect((await queued).status).toBe(WriteStatus.Rejected); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("阶段、次数、预算和来源依赖篡改在私存及合法哈希重放中拒绝", async () => {
    const env = await setup();
    try {
      const candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const mutate of [(value: AddBatchFinishCommit) => Reflect.set(progress(value), "stage", AddStage.Source),
        (value: AddBatchFinishCommit) => Reflect.set(progress(value).clean_progress!, "cycle_count", 3),
        (value: AddBatchFinishCommit) => Reflect.set(value.changes[0].replacement.value.budgets[0]!, "used_steps", "99"),
        (value: AddBatchFinishCommit) => { const source = progress(value).dependency_versions.sources[0]!; return Reflect.set(source, "inventory_version", source.inventory_version + 1); }]) {
        const forged = structuredClone(candidate); expect(mutate(forged)).toBe(true); expect(validDraft(forged).valid).toBe(true);
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, forged);
      }
    } finally { await env.port.close(); }
  }, 60000);
  it("设备版本、完成传输节点或清洗节点失配在私存及重放中拒绝", async () => {
    const env = await setup();
    try {
      const candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const forged of [{ ...candidate, payload: { ...candidate.payload, expected_device_version: candidate.payload.expected_device_version + 1 } },
        { ...candidate, payload: { ...candidate.payload, transfer_node_id: randomUUID() } }, { ...candidate, payload: { ...candidate.payload, clean_node_id: null } }]) {
        expect(validDraft(forged).valid).toBe(true); expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); rejectReplay(env, forged);
      }
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("同步失败保留原 Done、已用预算和设备", async () => {
    const env = await setup();
    try {
      const before = views(env), candidate = draft(env); env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected add batch finish failure.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复保留已用预算，并拒绝旧收尾及新提交身份的旧内容", async () => {
    const env = await setup();
    try {
      const candidate = draft(env), before = views(env), source = replay(env), files = new MemoryJournalFiles(), writer = new JournalWriter({ files, handle: files.handle, codec: env.codec,
        initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value.status).toBe(TaskStatus.Interrupted); expect(task?.value.budgets).toEqual(before.task.value.budgets);
      for (const stale of [candidate, { ...candidate, commit_id: randomUUID(), correlation: { ...candidate.correlation, operation_id: randomUUID() } }]) expect((await writer.commit(stale)).status).toBe(WriteStatus.Rejected);
      expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("闭合变体拒绝其他阶段字段及原生关联", async () => {
    const env = await setup();
    try {
      const candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      expect(candidate.payload.operation).toBe(AddLifecycleOperation.FinishBatch);
      for (const forged of [{ ...candidate, payload: { ...candidate.payload, inventory_id: randomUUID() } }, { ...candidate, correlation: { ...candidate.correlation, unit_id: randomUUID() } }]) {
        expect(validDraft(forged).valid).toBe(false); expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
      }
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
