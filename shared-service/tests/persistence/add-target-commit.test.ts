import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { AddTargetCommitSchema, AddLifecycleOperation } from "../../../contracts/src/add-lifecycle-commit.js";
import type { AddTargetCommit } from "../../../contracts/src/add-lifecycle-commit.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { prepareAddTargetCommit } from "../../src/application/tasks/add-lifecycle-draft.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { addTargetRuntime as setup } from "../fixtures/add-target.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function targetProgress(draft: AddTargetCommit) {
  const progress = draft.changes[0].replacement.value.progress;
  if (progress?.action !== ActionType.Add || progress.completed || !progress.transfer_progress) throw new Error("Target transfer required."); return progress;
}
function views(env: Runtime) {
  const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) };
}
function draft(env: Runtime): AddTargetCommit {
  const input = env.current(); return prepareAddTargetCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(),
    parent_node_id: input.task.value.progress!.node_id, transfer_node_id: randomUUID(), correlation: {} });
}
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  const current = views(env); expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); }
  return source;
}
function rejectReplay(env: Runtime, candidate: AddTargetCommit) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, before = views(env), { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("添加首次目标批次准备提交与重放", () => {
  it("独立 Worker 完成取液抬针后只发布目标批次与预算，零发送且完整重放", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), candidate = draft(env), first = await env.writer.commit(candidate); expect(first.status).toBe(WriteStatus.Durable);
      expect(candidate.payload.operation).toBe(AddLifecycleOperation.PrepareTarget); const after = views(env);
      expect(after.task.value.progress).toMatchObject({ stage: AddStage.Target, batch_steps: "100", delivered_steps: "0",
        transfer_progress: { direction: TransferDirection.Dispense, stage: TransferStage.Lift, confirmed_steps: "0", selected_steps: "100" } });
      expect(after.task.value.budgets[0]).toMatchObject({ reserved_steps: "100", used_steps: "0" });
      expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories); expect(submit).not.toHaveBeenCalled(); replay(env);
      const bytes = Buffer.from(env.files.bytes); expect(await env.writer.commit(candidate)).toMatchObject({ status: WriteStatus.AlreadyCommitted }); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("同步前保持旧任务及零预算占用，两个旧准备排队时仅首个发布", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      const before = views(env), first = draft(env), second = draft(env);
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = env.writer.commit(first);
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Target did not reach synchronization: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); const queued = env.writer.commit(second); released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      const after = views(env), bytes = Buffer.from(env.files.bytes); expect((await queued).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(after); expect(env.files.bytes).toEqual(bytes); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("同步失败保留原任务、预算及药品内容，后续提交阻塞", async () => {
    const env = await setup();
    try {
      const before = views(env), candidate = draft(env); env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected add target preparation failure.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
      expect((await env.writer.commit({ ...candidate, commit_id: randomUUID() })).status).toBe(WriteStatus.StorageFault);
    } finally { await env.port.close(); }
  }, 60000);
  it("阶段、目标、预算及来源依赖篡改在私存和合法哈希重放中拒绝", async () => {
    const env = await setup();
    try {
      const candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      const edits = [(copy: AddTargetCommit) => Reflect.set(copy.changes[0].replacement.value.progress!, "stage", AddStage.Dispense),
        (copy: AddTargetCommit) => Reflect.set(targetProgress(copy).transfer_progress!.location, "tube_id", 1),
        (copy: AddTargetCommit) => Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "reserved_steps", "99"),
        (copy: AddTargetCommit) => Reflect.set(copy.changes[0].replacement.value.progress!.dependency_versions, "sources", []),
        (copy: AddTargetCommit) => Reflect.set(copy.payload, "expected_device_version", copy.payload.expected_device_version + 1)];
      for (const edit of edits) {
        const altered = structuredClone(candidate); edit(altered); expect(createValidator(AddTargetCommitSchema)(altered).valid).toBe(true);
        expect((await env.writer.commit(altered)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, altered);
      }
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
    } finally { await env.port.close(); }
  }, 60000);
  it.each([false, true])("正式恢复拒绝旧目标候选，已发布预算 %s 按原值保留", async committed => {
    const env = await setup();
    try {
      const stale = draft(env); if (committed) expect((await env.writer.commit(stale)).status).toBe(WriteStatus.Durable);
      const before = views(env), source = replay(env), files = new MemoryJournalFiles(), writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value.status).toBe(TaskStatus.Interrupted); expect(task?.value.budgets).toEqual(before.task.value.budgets);
      expect(task?.value.budgets[0]!.reserved_steps).toBe(committed ? "100" : "0");
      expect((await writer.commit({ ...stale, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected);
      expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("闭合变体拒绝取液字段及原生关联，已发布内容保留原值", async () => {
    const env = await setup();
    try {
      const candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const altered of [{ ...candidate, payload: { ...candidate.payload, inventory_id: randomUUID() } }, { ...candidate, correlation: { ...candidate.correlation, unit_id: randomUUID() } }]) {
        expect(createValidator(AddTargetCommitSchema)(altered).valid).toBe(false);
        expect((await env.writer.commit(altered)).status).toBe(WriteStatus.Rejected);
      }
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
      expect(candidate.event_type).toBe(JournalEventType.AddLifecycleCommitted);
    } finally { await env.port.close(); }
  }, 60000);
});
