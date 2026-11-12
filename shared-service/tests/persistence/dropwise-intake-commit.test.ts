import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { DropwiseIntakeCommitSchema, DropwiseLifecycleOperation } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DropwiseIntakeCommit } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { prepareDropwiseIntakeCommit } from "../../src/application/tasks/dropwise-lifecycle-draft.js";
import { DropwiseIntakeErrorCode } from "../../src/application/tasks/dropwise-intake-context.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createDropwiseIntakeStore as setup, replayDropwiseIntake as replay } from "../fixtures/dropwise-intake-store.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Environment = Awaited<ReturnType<typeof setup>>;
function draft(env: Environment, input = env.current()): DropwiseIntakeCommit {
  const parent = input.task.value.progress; if (!parent) throw new Error("Current dropwise required.");
  return prepareDropwiseIntakeCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent.node_id, transfer_node_id: randomUUID(),
    correlation: { unit_id: randomUUID(), communication_generation: randomUUID(), pico_request_id: 9, member_index: 1 } });
}
function progress(candidate: DropwiseIntakeCommit) {
  const parent = candidate.changes[0].replacement.value.progress;
  if (parent?.action !== ActionType.Dropwise || parent.completed) throw new Error("Dropwise progress required."); return parent;
}
function views(env: Environment) { const { task, device, inventories } = env.current(); return { task, device, inventories }; }
function records(env: Environment) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function expectReplay(env: Environment) {
  const source = replay(env), current = views(env); expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory); return source;
}
function rejectReplay(env: Environment, candidate: DropwiseIntakeCommit) {
  const source = expectReplay(env), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.instance, segment_id: env.segment, recorded_at: new Date().toISOString() });
  const before = views(env); expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow("Dropwise lifecycle does not match");
  expect(source.status().last_verified_boundary).toEqual(boundary); expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
  for (const inventory of before.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
describe("滴加来源补取准备提交", () => {
  it.each([false, true])("真实检查后仅发布Source/lift并重放，原回执复用（分数余液=%s）", async fraction => {
    const env = await setup(fraction), before = views(env), candidate = draft(env);
    expect(candidate.payload.operation).toBe(DropwiseLifecycleOperation.PrepareIntake); expect(candidate.payload.inventory_id).toBe(fixtureId(41));
    for (const name of ["unit_id", "communication_generation", "pico_request_id", "member_index"]) expect(candidate.correlation).not.toHaveProperty(name);
    const first = await env.writer.commit(candidate); expect(first.status).toBe(WriteStatus.Durable);
    const after = views(env); expect(after.task).toEqual(candidate.changes[0].replacement); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
    expect(after.task.value.progress).toMatchObject({ stage: DropwiseStage.Source, total_steps: "23", portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0",
      transfer_progress: { stage: TransferStage.Lift, selected_steps: "23", source_id: fixtureId(41), batch_id: fixtureId(51) } });
    expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories); expect(records(env).some(record => record.event_type === JournalEventType.SendIntent)).toBe(false); expectReplay(env);
    if (first.status !== WriteStatus.Durable) throw new Error("Durable required.");
    const bytes = Buffer.from(env.files.bytes); expect(await env.writer.commit(candidate)).toMatchObject({ status: WriteStatus.AlreadyCommitted, receipt: first.receipt }); expect(env.files.bytes).toEqual(bytes);
  });
  it("同步前旧状态可见，排队旧准备仅首个发布", async () => {
    const env = await setup(), before = views(env), first = draft(env), second = draft(env), entered = gate(), released = gate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; }; const pending = env.writer.commit(first);
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Intake did not reach sync."); })]);
      expect(views(env)).toEqual(before); const queued = env.writer.commit(second); released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      const after = views(env), bytes = Buffer.from(env.files.bytes); expect((await queued).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(after); expect(env.files.bytes).toEqual(bytes); expectReplay(env);
    } finally { released.release(); await pending; }
  });
  it("同步失败保留原任务并冻结后续写入", async () => {
    const env = await setup(), candidate = draft(env), before = views(env);
    env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected dropwise intake failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
    expect((await env.writer.commit({ ...candidate, commit_id: randomUUID() })).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
  });
  it("传输量、份状态、预算、来源依赖和旧版本在私存与合法哈希重放中拒绝", async () => {
    const env = await setup(), candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
    const edits = [(copy: DropwiseIntakeCommit) => Reflect.set(progress(copy).transfer_progress!, "selected_steps", "22"),
      (copy: DropwiseIntakeCommit) => Reflect.set(progress(copy), "portion_steps", "3"),
      (copy: DropwiseIntakeCommit) => Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "reserved_steps", "1"),
      (copy: DropwiseIntakeCommit) => Reflect.set(progress(copy).dependency_versions.sources[0]!, "inventory_version", 2),
      (copy: DropwiseIntakeCommit) => Reflect.set(copy.payload, "expected_inventory_version", 2),
      (copy: DropwiseIntakeCommit) => Reflect.set(copy.payload, "inventory_id", fixtureId(44)),
      (copy: DropwiseIntakeCommit) => Reflect.set(copy.payload, "expected_device_version", copy.payload.expected_device_version + 1),
      (copy: DropwiseIntakeCommit) => Reflect.set(copy.payload, "parent_node_id", randomUUID())];
    for (const edit of edits) {
      const altered = structuredClone(candidate); edit(altered); expect(createValidator(DropwiseIntakeCommitSchema)(altered).valid).toBe(true);
      expect((await env.writer.commit(altered)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, altered);
    }
  });
  it("同版本读取副本伪造库存仍被私存重算拒绝", async () => {
    const env = await setup(), before = views(env), input = env.current(), inventory = input.inventories.find(value => value.entity_id === fixtureId(41))!;
    Reflect.set(inventory.value, "remaining", { numerator: "25", denominator: "1" }); const forged = draft(env, input);
    expect(progress(forged).transfer_progress?.selected_steps).toBe("1"); expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); rejectReplay(env, forged);
    expect((await env.writer.commit(draft(env))).status).toBe(WriteStatus.Durable); expectReplay(env);
  });
  it("闭合变体、未知操作和本地任务模式保持拒绝语义", async () => {
    const env = await setup(), candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
    for (const edit of [(copy: DropwiseIntakeCommit) => Reflect.set(copy.correlation, "unit_id", randomUUID()),
      (copy: DropwiseIntakeCommit) => Reflect.set(copy, "extra", true), (copy: DropwiseIntakeCommit) => Reflect.set(copy.payload, "operation", "unsupported"),
      (copy: DropwiseIntakeCommit) => Reflect.set(copy, "changes", [...copy.changes, { entity_kind: EntityKind.Inventory, entity_id: fixtureId(41), expected_version: 1, replacement: env.writer.readInventory(fixtureId(41)) }])]) {
      const altered = structuredClone(candidate); edit(altered); expect(createValidator(DropwiseIntakeCommitSchema)(altered).valid).toBe(false); expect((await env.writer.commit(altered)).status).toBe(WriteStatus.Rejected);
    }
    const files = new MemoryJournalFiles(), local = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: null,
      storage_epoch: 1, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_local_task_commits: true });
    expect((await local.commit(candidate)).status).toBe(WriteStatus.Rejected); expect(files.bytes.byteLength).toBe(0); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  });
  it.each([false, true])("正式恢复拒绝旧候选和重新构造，保留已发布准备量（已发布=%s）", async prepared => {
    const env = await setup(), stale = draft(env); if (prepared) expect((await env.writer.commit(stale)).status).toBe(WriteStatus.Durable);
    const before = views(env), source = expectReplay(env), files = new MemoryJournalFiles();
    const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
      storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
    expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.input.now_ms })).status).toBe(WriteStatus.Durable);
    const task = writer.readTask(before.task.entity_id)!, device = writer.readDevice(before.device.entity_id)!, inventories = before.inventories.map(value => writer.readInventory(value.entity_id)!);
    expect(task.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: [{ used_steps: "0", reserved_steps: "0" }], progress: before.task.value.progress });
    const bytes = Buffer.from(files.bytes); expect((await writer.commit({ ...stale, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected);
    expect(writer.readTask(task.entity_id)).toEqual(task); expect(writer.readDevice(device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    expect(() => draft(env, { ...env.current(), task, device, inventories })).toThrowError(expect.objectContaining({ code: DropwiseIntakeErrorCode.InvalidState }));
  });
});
