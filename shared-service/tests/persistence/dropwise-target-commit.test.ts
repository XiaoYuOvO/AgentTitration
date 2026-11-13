import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { DropwiseTargetCommitSchema, DropwiseLifecycleOperation } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DropwiseTargetCommit } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { prepareDropwiseTargetCommit } from "../../src/application/tasks/dropwise-lifecycle-draft.js";
import { DropwiseIntakeErrorCode as Code } from "../../src/application/tasks/dropwise-intake-context.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createDropwiseTargetStore as setup } from "../fixtures/dropwise-target-store.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Environment = Awaited<ReturnType<typeof setup>>;
function draft(env: Environment, input = env.current()): DropwiseTargetCommit {
  const parent = input.task.value.progress; if (!parent) throw new Error("Current dropwise required.");
  return prepareDropwiseTargetCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent.node_id, transfer_node_id: randomUUID(),
    correlation: { unit_id: randomUUID(), communication_generation: randomUUID(), pico_request_id: 9, member_index: 1 } });
}
function progress(candidate: DropwiseTargetCommit) { const parent = candidate.changes[0].replacement.value.progress;
  if (parent?.action !== ActionType.Dropwise || parent.completed || !parent.transfer_progress) throw new Error("Dropwise transfer required."); return parent; }
function views(env: Environment) { const { task, device, inventories } = env.current(); return { task, device, inventories }; }
function records(env: Environment) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function replay(env: Environment) {
  const source = new SimulationJournalReplay(2), current = views(env);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory); return source;
}
function rejectReplay(env: Environment, candidate: DropwiseTargetCommit) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.instance, segment_id: env.segment, recorded_at: new Date().toISOString() });
  const before = views(env); expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow("Dropwise lifecycle does not match");
  expect(source.status().last_verified_boundary).toEqual(boundary); expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
  for (const inventory of before.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
describe("滴加目标准备提交", () => {
  it.each([false, true])("两条真实入口仅发布首份2脉冲预算，零新增发送并重放（已补取=%s）", async completed => {
    const env = await setup(completed);
    try {
      const before = views(env), candidate = draft(env), sendCount = records(env).filter(record => record.event_type === JournalEventType.SendIntent).length;
      expect(candidate.payload.operation).toBe(DropwiseLifecycleOperation.PrepareTarget); expect(candidate.payload).not.toHaveProperty("inventory_id");
      for (const name of ["unit_id", "communication_generation", "pico_request_id", "member_index"]) expect(candidate.correlation).not.toHaveProperty(name);
      const first = await env.writer.commit(candidate); expect(first.status).toBe(WriteStatus.Durable);
      const after = views(env); expect(after.task).toEqual(candidate.changes[0].replacement);
      expect(after.task.value).toMatchObject({ budgets: [{ used_steps: "0", reserved_steps: "2" }], progress: { stage: DropwiseStage.Target, total_steps: "23", portion_index: 0,
        portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0", batch_index: 0, transfer_progress: { stage: TransferStage.Lift, selected_steps: "2", confirmed_steps: "0" } } });
      expect(after.task.value.progress?.dependency_versions).toEqual(before.task.value.progress?.dependency_versions);
      expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
      expect(records(env).filter(record => record.event_type === JournalEventType.SendIntent)).toHaveLength(sendCount); replay(env);
      if (first.status !== WriteStatus.Durable) throw new Error("Durable required.");
      const bytes = Buffer.from(env.files.bytes); expect(await env.writer.commit(candidate)).toMatchObject({ status: WriteStatus.AlreadyCommitted, receipt: first.receipt }); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.close(); }
  }, 60000);
  it("同步前旧任务与零占用可见，排队旧候选只发布首个", async () => {
    const env = await setup(), before = views(env), first = draft(env), second = draft(env), entered = gate(), released = gate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; }; const pending = env.writer.commit(first);
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Target did not reach sync."); })]);
      expect(views(env)).toEqual(before); const queued = env.writer.commit(second); released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      const after = views(env), bytes = Buffer.from(env.files.bytes); expect((await queued).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(after); expect(env.files.bytes).toEqual(bytes); replay(env);
    } finally { released.release(); await pending; await env.close(); }
  });
  it("同步失败保持原任务并冻结后续提交", async () => {
    const env = await setup();
    try {
      const candidate = draft(env), before = views(env);
      env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected target preparation fault.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
      expect((await env.writer.commit({ ...candidate, commit_id: randomUUID() })).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
    } finally { await env.close(); }
  });
  it("私存及合法哈希重放拒绝份量、选量、预算、目标、来源依赖与版本篡改", async () => {
    const env = await setup(true);
    try {
      const candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      const edits = [(copy: DropwiseTargetCommit) => Reflect.set(progress(copy), "portion_steps", "3"),
        (copy: DropwiseTargetCommit) => Reflect.set(progress(copy).transfer_progress!, "selected_steps", "1"),
        (copy: DropwiseTargetCommit) => Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "reserved_steps", "1"),
        (copy: DropwiseTargetCommit) => Reflect.set(progress(copy).transfer_progress!.location, "tube_id", 1),
        (copy: DropwiseTargetCommit) => Reflect.set(progress(copy).dependency_versions.sources[0]!, "inventory_version", 999),
        (copy: DropwiseTargetCommit) => Reflect.set(copy.payload, "expected_device_version", copy.payload.expected_device_version + 1),
        (copy: DropwiseTargetCommit) => Reflect.set(copy.payload, "parent_node_id", randomUUID())];
      for (const edit of edits) {
        const forged = structuredClone(candidate); edit(forged); expect(createValidator(DropwiseTargetCommitSchema)(forged).valid).toBe(true);
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, forged);
      }
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable); replay(env);
    } finally { await env.close(); }
  }, 60000);
  it("同版本外部内容副本不能改变私存份内选量", async () => {
    const env = await setup();
    try {
      const before = views(env), input = env.current(); Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "25", denominator: "1" });
      const forged = draft(env, input); expect(progress(forged).transfer_progress?.selected_steps).toBe("1");
      expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); rejectReplay(env, forged);
      expect((await env.writer.commit(draft(env))).status).toBe(WriteStatus.Durable); replay(env);
    } finally { await env.close(); }
  });
  it("闭合变体、错误父节点和本地任务模式保持拒绝", async () => {
    const env = await setup();
    try {
      const candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const edit of [(copy: DropwiseTargetCommit) => Reflect.set(copy.correlation, "unit_id", randomUUID()),
        (copy: DropwiseTargetCommit) => Reflect.set(copy.payload, "inventory_id", fixtureId(41)), (copy: DropwiseTargetCommit) => Reflect.set(copy.payload, "operation", "unsupported"),
        (copy: DropwiseTargetCommit) => Reflect.set(copy, "changes", [...copy.changes, { entity_kind: EntityKind.Device, entity_id: before.device.entity_id, expected_version: before.device.version, replacement: before.device }])]) {
        const forged = structuredClone(candidate); edit(forged); expect(createValidator(DropwiseTargetCommitSchema)(forged).valid).toBe(false); expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
      }
      expect(() => prepareDropwiseTargetCommit(env.current(), { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: randomUUID(), transfer_node_id: randomUUID(), correlation: {} }))
        .toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
      const files = new MemoryJournalFiles(), writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: null,
        storage_epoch: 1, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_local_task_commits: true });
      expect((await writer.commit(candidate)).status).toBe(WriteStatus.Rejected); expect(files.bytes.byteLength).toBe(0); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.close(); }
  });
  it.each([false, true])("正式恢复拒绝旧候选和重构，已发布目标预算保持（已准备=%s）", async prepared => {
    const env = await setup();
    try {
      const stale = draft(env); if (prepared) expect((await env.writer.commit(stale)).status).toBe(WriteStatus.Durable);
      const before = views(env), source = replay(env), files = new MemoryJournalFiles();
      const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
        storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id)!, device = writer.readDevice(before.device.entity_id)!;
      expect(task.value).toMatchObject({ status: TaskStatus.Interrupted, progress: before.task.value.progress, budgets: [{ used_steps: "0", reserved_steps: prepared ? "2" : "0" }] });
      const bytes = Buffer.from(files.bytes); expect((await writer.commit({ ...stale, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected);
      expect(writer.readTask(task.entity_id)).toEqual(task); expect(writer.readDevice(device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
      expect(() => draft(env, { ...env.current(), task, device })).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    } finally { await env.close(); }
  });
});
