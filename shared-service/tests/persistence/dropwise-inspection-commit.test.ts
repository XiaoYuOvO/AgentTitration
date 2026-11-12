import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { DropwiseInspectionCommitSchema } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DropwiseInspectionCommit } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { prepareDropwiseInspectionCommit } from "../../src/application/tasks/dropwise-inspection-commit.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createAddInspectionStore } from "../fixtures/add-inspection.js";
import { createDropwiseInspectionInput, dropwiseInspectionIdentity } from "../fixtures/dropwise-inspection.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Environment = Awaited<ReturnType<typeof createAddInspectionStore>>;
function views(env: Environment) { return { ...env.current(), facts: [] }; }
function draft(env: Environment) { return prepareDropwiseInspectionCommit(env.current(), dropwiseInspectionIdentity()); }
function records(env: Environment) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function replay(env: Environment) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  const current = env.current(); expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory); return source;
}
function rejectReplay(env: Environment, candidate: DropwiseInspectionCommit) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, before = views(env), { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.instance, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("滴加启动检查提交与重放", () => {
  it.each([false, true])("Accepted原子启动，零发送并完整重放（复用=%s）", async reuse => {
    const env = await createAddInspectionStore(createDropwiseInspectionInput(reuse ? "75" : "0", "2")), before = views(env), candidate = draft(env);
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
    const after = views(env); expect(after.task.value).toMatchObject({ status: TaskStatus.Running, progress: { stage: reuse ? DropwiseStage.Target : DropwiseStage.Source,
      total_steps: "23", portion_steps: "2", portion_index: 0, portion_delivered_steps: "0", delivered_steps: "0" } });
    expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
    expect(records(env).some(record => record.event_type === JournalEventType.SendIntent)).toBe(false); replay(env);
    const bytes = Buffer.from(env.files.bytes), repeated = await env.writer.commit(candidate);
    expect(repeated.status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
  });
  it.each([false, true])("暂停原子保存并保留物理状态（锁定=%s）", async locked => {
    const base = createDropwiseInspectionInput("25", "1", fixtureId(42));
    const input = locked ? { ...base, device: { ...base.device, value: { ...base.device.value, unresolved_effects: [randomUUID()] } } } : base;
    const env = await createAddInspectionStore(input), before = views(env);
    expect((await env.writer.commit(draft(env))).status).toBe(WriteStatus.Durable);
    const after = views(env); expect(after.task.value).toMatchObject({ status: TaskStatus.Paused, progress: { stage: DropwiseStage.Inspect, portion_steps: "2" },
      pause: { locked, reason: locked ? PauseReason.DeviceUnknown : PauseReason.PreconditionFailed } });
    expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets); replay(env);
  });
  it("同步前保持Accepted，两个旧候选排队时仅首个发布", async () => {
    const env = await createAddInspectionStore(createDropwiseInspectionInput()), before = views(env), first = draft(env), second = draft(env), entered = gate(), released = gate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; }; const pending = env.writer.commit(first);
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Inspection did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); const queued = env.writer.commit(second); released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      const after = views(env), bytes = Buffer.from(env.files.bytes); expect((await queued).status).toBe(WriteStatus.Rejected);
      expect(views(env)).toEqual(after); expect(env.files.bytes).toEqual(bytes); replay(env);
    } finally { released.release(); await pending; }
  });
  it("同步失败保留原启动状态并冻结后续写入", async () => {
    const env = await createAddInspectionStore(createDropwiseInspectionInput()), before = views(env), candidate = draft(env);
    env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected dropwise inspection failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
    expect((await env.writer.commit({ ...candidate, commit_id: randomUUID() })).status).toBe(WriteStatus.StorageFault);
    expect(views(env)).toEqual(before); expect(records(env).some(record => record.event_type === JournalEventType.SendIntent)).toBe(false);
  });
  it("阶段、份状态、预算、暂停及旧设备版本篡改在私存和合法哈希重放中拒绝", async () => {
    const env = await createAddInspectionStore(createDropwiseInspectionInput()), candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
    for (const edit of [(copy: DropwiseInspectionCommit) => Reflect.set(copy.changes[0].replacement.value.progress!, "stage", DropwiseStage.Target),
      (copy: DropwiseInspectionCommit) => Reflect.set(copy.changes[0].replacement.value.progress!, "portion_steps", "3"),
      (copy: DropwiseInspectionCommit) => Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "reserved_steps", "1"),
      (copy: DropwiseInspectionCommit) => { const value = copy.changes[0].replacement.value; Reflect.set(value, "status", TaskStatus.Paused);
        Reflect.set(value, "pause", { pause_id: copy.payload.pause_id, action_id: copy.correlation.action_id, reason: PauseReason.PreconditionFailed, locked: false,
          required_items: [], reconciliation_id: null, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] }); },
      (copy: DropwiseInspectionCommit) => Reflect.set(copy.payload, "expected_device_version", copy.payload.expected_device_version + 1)]) {
      const altered = structuredClone(candidate); edit(altered); expect(createValidator(DropwiseInspectionCommitSchema)(altered).valid).toBe(true);
      expect((await env.writer.commit(altered)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, altered);
    }
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
  });
  it("正式恢复中断Accepted任务后拒绝旧检查候选", async () => {
    const env = await createAddInspectionStore(createDropwiseInspectionInput()), stale = draft(env), source = replay(env), files = new MemoryJournalFiles();
    const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
      storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
    expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.input.now_ms })).status).toBe(WriteStatus.Durable);
    const task = writer.readTask(env.input.task.entity_id), device = writer.readDevice(env.input.device.entity_id), bytes = Buffer.from(files.bytes);
    expect(task?.value.status).toBe(TaskStatus.Interrupted); expect(device?.value.liquid_path.knowledge).toBe(PhysicalKnowledge.Unknown);
    expect((await writer.commit({ ...stale, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected);
    expect(writer.readTask(env.input.task.entity_id)).toEqual(task); expect(writer.readDevice(env.input.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
  });
  it("闭合提交拒绝库存字段或原生关联", async () => {
    const env = await createAddInspectionStore(createDropwiseInspectionInput()), candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
    for (const altered of [{ ...candidate, payload: { ...candidate.payload, inventory_id: randomUUID() } }, { ...candidate, correlation: { ...candidate.correlation, unit_id: randomUUID() } }]) {
      expect(createValidator(DropwiseInspectionCommitSchema)(altered).valid).toBe(false); expect((await env.writer.commit(altered)).status).toBe(WriteStatus.Rejected);
    }
    expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  });
});
