import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { AddIntakeDraftSchema, AddLifecycleOperation } from "../../../contracts/src/add-lifecycle-commit.js";
import type { AddIntakeDraft } from "../../../contracts/src/add-lifecycle-commit.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { prepareAddIntakeCommit } from "../../src/application/tasks/transfer/add-lifecycle-draft.js";
import { AddIntakeErrorCode } from "../../src/application/tasks/transfer/add-intake-context.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createAddIntakeStore as setup, replayAddIntake as replay } from "../fixtures/add-intake-store.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Environment = Awaited<ReturnType<typeof setup>>;
function draft(env: Environment, input = env.current()): AddIntakeDraft {
  const parent = input.task.value.progress; if (!parent) throw new Error("Current add required.");
  return prepareAddIntakeCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent.node_id, transfer_node_id: randomUUID(),
    correlation: { unit_id: randomUUID(), communication_generation: randomUUID(), pico_request_id: 9, member_index: 1 } });
}
function views(env: Environment) { const { task, device, inventories } = env.current(); return { task, device, inventories }; }
function records(env: Environment) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function expectReplayReject(env: Environment, candidate: AddIntakeDraft) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const before = [source.readTask(env.input.task.entity_id), source.readDevice(env.input.device.entity_id), source.readInventory(fixtureId(41))];
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.instance, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow("Add lifecycle does not match");
  expect([source.readTask(env.input.task.entity_id), source.readDevice(env.input.device.entity_id), source.readInventory(fixtureId(41))]).toEqual(before);
  expect(source.status().last_verified_boundary).toEqual(boundary);
}
describe("添加首次网格来源准备提交", () => {
  it.each([false, true])("清洗交接 %s 的来源准备只发布任务，并重放同值和复用原回执", async cleaned => {
    const env = await setup(cleaned);
    try {
      const before = views(env), candidate = draft(env), sends = records(env).filter(record => record.event_type === JournalEventType.SendIntent).length;
      expect(candidate.payload.operation).toBe(AddLifecycleOperation.PrepareIntake); expect(candidate.payload.inventory_id).toBe(fixtureId(41));
      for (const name of ["unit_id", "communication_generation", "pico_request_id", "member_index"]) expect(candidate.correlation).not.toHaveProperty(name);
      const first = await env.writer.commit(candidate); expect(first.status).toBe(WriteStatus.Durable);
      const after = views(env); expect(after.task).toEqual(candidate.changes[0].replacement); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(after.task.value.progress).toMatchObject({ stage: AddStage.Source, batch_steps: "100", delivered_steps: "0", clean_progress: null,
        transfer_progress: { stage: TransferStage.Lift, selected_steps: "100", source_id: fixtureId(41), batch_id: fixtureId(51) } });
      expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
      expect(records(env).filter(record => record.event_type === JournalEventType.SendIntent)).toHaveLength(sends);
      const source = replay(env); expect(source.readTask(after.task.entity_id)).toEqual(after.task); expect(source.readDevice(after.device.entity_id)).toEqual(after.device);
      for (const inventory of after.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
      const bytes = Buffer.from(env.files.bytes); if (first.status !== WriteStatus.Durable) throw new Error("Durable intake required.");
      expect(await env.writer.commit(candidate)).toMatchObject({ status: WriteStatus.AlreadyCommitted, receipt: first.receipt }); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.close(); }
  }, 60000);
  it("同步前旧状态可见，两个旧准备排队时仅首个发布", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      const before = views(env), first = draft(env), second = draft(env);
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = env.writer.commit(first);
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Intake did not reach synchronization."); })]);
      expect(views(env)).toEqual(before); const queued = env.writer.commit(second); released.release();
      expect((await pending).status).toBe(WriteStatus.Durable); const after = views(env), bytes = Buffer.from(env.files.bytes);
      expect((await queued).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(after); expect(env.files.bytes).toEqual(bytes);
    } finally { released.release(); await env.close(); }
  }, 60000);
  it("同步失败保留旧任务、设备及库存，并阻塞后续提交", async () => {
    const env = await setup();
    try {
      const candidate = draft(env), before = views(env);
      env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected add preparation failure.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
      expect((await env.writer.commit({ ...candidate, commit_id: randomUUID() })).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
    } finally { await env.close(); }
  }, 60000);
  it("选量、预算、来源依赖、设备及库存版本篡改在写入器和合法哈希重放中拒绝", async () => {
    const env = await setup();
    try {
      const candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      const edits = [(copy: AddIntakeDraft) => Reflect.set(copy.changes[0].replacement.value.progress!, "batch_steps", "99"),
        (copy: AddIntakeDraft) => Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "reserved_steps", "1"),
        (copy: AddIntakeDraft) => Reflect.set(copy.changes[0].replacement.value.progress!.dependency_versions.sources[0]!, "inventory_version", 2),
        (copy: AddIntakeDraft) => Reflect.set(copy.payload, "expected_inventory_version", 2),
        (copy: AddIntakeDraft) => Reflect.set(copy.payload, "inventory_id", fixtureId(44)),
        (copy: AddIntakeDraft) => Reflect.set(copy.payload, "expected_device_version", copy.payload.expected_device_version + 1),
        (copy: AddIntakeDraft) => Reflect.set(copy.payload, "parent_node_id", randomUUID())];
      for (const edit of edits) {
        const copy = structuredClone(candidate); edit(copy); expect(createValidator(AddIntakeDraftSchema)(copy).valid).toBe(true);
        expect((await env.writer.commit(copy)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expectReplayReject(env, copy);
      }
    } finally { await env.close(); }
  }, 60000);
  it("原生关联、额外字段、库存替换和本地任务模式均拒绝该事件", async () => {
    const env = await setup(false);
    try {
      const candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      const invalid = [{ ...candidate, correlation: { ...candidate.correlation, unit_id: randomUUID() } }, { ...candidate, extra: true },
        { ...candidate, changes: [...candidate.changes, { entity_kind: EntityKind.Inventory, entity_id: fixtureId(41), expected_version: 1, replacement: env.writer.readInventory(fixtureId(41)) }] }];
      for (const copy of invalid) expect((await env.writer.commit(copy as AddIntakeDraft)).status).toBe(WriteStatus.Rejected);
      const files = new MemoryJournalFiles(), local = new JournalWriter({ files, handle: files.handle, codec: createSimulationJournalCodec(), initial_offset: 0,
        last_durable_boundary: null, storage_epoch: 1, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_local_task_commits: true });
      expect((await local.commit(candidate)).status).toBe(WriteStatus.Rejected); expect(files.bytes.byteLength).toBe(0);
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.close(); }
  }, 60000);
  it("外部读取副本不能伪造同版本库存选量，私存仍从原基值重算", async () => {
    const env = await setup();
    try {
      const before = views(env), input = env.current(), inventory = input.inventories.find(entry => entry.entity_id === fixtureId(41))!;
      Reflect.set(inventory.value, "remaining", { numerator: "25", denominator: "1" });
      const forged = draft(env, input); expect(forged.changes[0].replacement.value.progress).toMatchObject({ batch_steps: "1" });
      expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expectReplayReject(env, forged);
      const fresh = draft(env); expect((await env.writer.commit(fresh)).status).toBe(WriteStatus.Durable);
    } finally { await env.close(); }
  }, 60000);
  it("未提交的旧首次准备候选在正式恢复后拒绝，刷新版本也不能继续准备", async () => {
    const env = await setup(false);
    try {
      const stale = draft(env), before = views(env); expect(before.task.value.progress).toMatchObject({ stage: AddStage.Source, transfer_progress: null });
      const source = replay(env), boundary = source.status().last_verified_boundary, files = new MemoryJournalFiles();
      const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: boundary, storage_epoch: 2,
        service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id)!, device = writer.readDevice(before.device.entity_id)!, inventories = before.inventories.map(entry => writer.readInventory(entry.entity_id)!);
      expect(task.value).toMatchObject({ status: TaskStatus.Interrupted, progress: { stage: AddStage.Source, transfer_progress: null } });
      const bytes = Buffer.from(files.bytes);
      expect((await writer.commit(stale)).status).toBe(WriteStatus.Rejected);
      expect(writer.readTask(task.entity_id)).toEqual(task); expect(writer.readDevice(device.entity_id)).toEqual(device);
      expect(before.inventories.map(entry => writer.readInventory(entry.entity_id))).toEqual(inventories); expect(files.bytes).toEqual(bytes);
      expect(() => draft(env, { ...env.current(), task, device, inventories })).toThrowError(expect.objectContaining({ code: AddIntakeErrorCode.InvalidState }));
    } finally { await env.close(); }
  }, 60000);
  it("正式恢复保留准备量与零预算占用，并拒绝旧准备候选", async () => {
    const env = await setup();
    try {
      const stale = draft(env); expect((await env.writer.commit(stale)).status).toBe(WriteStatus.Durable);
      const prepared = views(env), source = replay(env), boundary = source.status().last_verified_boundary, files = new MemoryJournalFiles();
      const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: boundary, storage_epoch: 2,
        service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.now() })).status).toBe(WriteStatus.Durable);
      expect(writer.readTask(prepared.task.entity_id)?.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: [{ used_steps: "0", reserved_steps: "0" }],
        progress: { stage: AddStage.Source, batch_steps: "100", transfer_progress: { stage: TransferStage.Lift } } });
      expect(writer.readInventory(fixtureId(41))).toEqual(prepared.inventories.find(entry => entry.entity_id === fixtureId(41)));
      const interrupted = writer.readTask(prepared.task.entity_id), bytes = Buffer.from(files.bytes);
      expect((await writer.commit({ ...stale, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected); expect(writer.readTask(prepared.task.entity_id)).toEqual(interrupted); expect(files.bytes).toEqual(bytes);
    } finally { await env.close(); }
  }, 60000);
});
