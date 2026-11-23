import { journalRecords } from "../fixtures/journal-records.js";
import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { TitrationInspectionDraftSchema, TitrationInspectionRecordSchema } from "../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationInspectionDraft } from "../../../contracts/src/titration-lifecycle-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { prepareTitrationInspectionCommit } from "../../src/application/tasks/titration/titration-inspection-commit.js";
import { analyzeTaskAcceptanceResources } from "../../src/domain/task-acceptance-resources.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { createTitrationInspectionStore, titrationInspectionCommitIdentity } from "../fixtures/titration-inspection-commit.js";
import { createTitrationInspectionInput } from "../fixtures/titration-inspection.js";

type Environment = Awaited<ReturnType<typeof createTitrationInspectionStore>>;
function draft(env: Environment) { return prepareTitrationInspectionCommit(env.current(), titrationInspectionCommitIdentity()); }
function records(env: Environment) { return journalRecords(env.files.bytes); }
function replay(env: Environment) {
  const source = new SimulationJournalReplay(2), current = env.current();
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
  return source;
}
function rejectReplay(env: Environment, candidate: TitrationInspectionDraft) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, before = env.current();
  const { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, {
    record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash, event_id: randomUUID(),
    service_instance_id: env.instance, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(createValidator(TitrationInspectionRecordSchema)(JSON.parse(Buffer.from(encoded.bytes).toString("utf8"))).valid).toBe(true);
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
  for (const inventory of before.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

describe("滴定检查提交、发布与重放", () => {
  it.each([false, true])("Durable只发布一个任务，零发送且物理状态原值（可信余液=%s）", async reuse => {
    const env = await createTitrationInspectionStore(createTitrationInspectionInput(reuse ? "75" : "0", "2"));
    const before = env.current(), candidate = draft(env), count = records(env).length;
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
    const after = env.current(), added = records(env).slice(count);
    expect(after.task).toEqual(candidate.changes[0].replacement);
    expect(after.task.value).toMatchObject({ status: TaskStatus.Running, task_version: 2, progress_seq: 1,
      progress: { stage: reuse ? TitrationStage.Target : TitrationStage.Source, vision_session_id: candidate.payload.vision_session_id,
        budget_nl: "575", used_steps: "0", reserved_steps: "0", dose_epoch: null, active_segment: null, refill_request: null, final_review: null } });
    expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources);
    expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
    expect(added).toHaveLength(1); expect(added[0]).toMatchObject({ event_type: JournalEventType.TitrationLifecycleCommitted,
      payload: { changes: candidate.changes, input_event_ids: [], settlement_keys: [] } });
    expect(records(env).some(record => record.event_type === JournalEventType.SendIntent || record.event_type === JournalEventType.DeviceObservation)).toBe(false);
    replay(env);
  });

  it.each([false, true])("普通或locked暂停原子持久化并完整重放（锁定=%s）", async locked => {
    const base = createTitrationInspectionInput("25", "1", fixtureId(42));
    const input = locked ? { ...base, device: { ...base.device, value: { ...base.device.value, unresolved_effects: [randomUUID()] } } } : base;
    const env = await createTitrationInspectionStore(input), before = env.current(), candidate = draft(env);
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
    const after = env.current();
    expect(after.task.value).toMatchObject({ status: TaskStatus.Paused, progress: { stage: TitrationStage.Inspect, node_index: 0,
      vision_session_id: candidate.payload.vision_session_id, dose_epoch: null, active_segment: null },
      pause: { pause_id: candidate.payload.pause_id, locked, reason: locked ? PauseReason.DeviceUnknown : PauseReason.PreconditionFailed,
        required_items: [], reconciliation_id: null, allowed_operations: locked ? [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile]
          : [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] } });
    expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories); replay(env);
  });

  it("AlreadyCommitted返回完整原回执，同commit不同内容拒绝", async () => {
    const env = await createTitrationInspectionStore(), candidate = draft(env), committed = await env.writer.commit(candidate);
    expect(committed.status).toBe(WriteStatus.Durable);
    if (committed.status !== WriteStatus.Durable) throw new Error("Durable inspection required.");
    const bytes = Buffer.from(env.files.bytes), after = env.current();
    expect(await env.writer.commit(candidate)).toEqual({ status: WriteStatus.AlreadyCommitted, commit_id: candidate.commit_id, receipt: committed.receipt });
    const changed = { ...candidate, correlation: { ...candidate.correlation, request_id: randomUUID() } };
    expect(createValidator(TitrationInspectionDraftSchema)(changed).valid).toBe(true);
    expect((await env.writer.commit(changed)).status).toBe(WriteStatus.Rejected); expect(env.files.bytes).toEqual(bytes); expect(env.current()).toEqual(after);
  });

  it("完整重放及fork保留重算和幂等前置检查，副本发布不改原索引", async () => {
    const env = await createTitrationInspectionStore(), before = env.current(), candidate = draft(env), source = replay(env), boundary = source.status().last_verified_boundary!;
    const state = SimulationJournalReplay.takeRecoveryState(source.finalizeForRecovery(), 2, boundary, randomUUID()).business, copy = state.fork();
    const prepared = copy.prepare(snapshotBusinessCommit(candidate, true)); expect(prepared.status).toBe(BusinessCommitPreparationStatus.Ready);
    if (prepared.status !== BusinessCommitPreparationStatus.Ready) throw new Error("Prepared fork required.");
    const committed = await env.writer.commit(candidate); expect(committed.status).toBe(WriteStatus.Durable);
    if (committed.status !== WriteStatus.Durable) throw new Error("Durable inspection required.");
    prepared.publish(committed.receipt);
    expect(copy.readTask(before.task.entity_id)).toEqual(env.current().task); expect(state.readTask(before.task.entity_id)).toEqual(before.task);
    expect(state.fork().prepare(snapshotBusinessCommit(candidate, true)).status).toBe(BusinessCommitPreparationStatus.Ready);
    const rebuilt = replay(env), claimed = SimulationJournalReplay.takeRecoveryState(rebuilt.finalizeForRecovery(), 2, rebuilt.status().last_verified_boundary, randomUUID()).business;
    expect(claimed.fork().prepare(snapshotBusinessCommit(candidate, true))).toEqual({ status: WriteStatus.AlreadyCommitted,
      commit_id: candidate.commit_id, receipt: { ...committed.receipt, storage_epoch: 2 } });
    const stale = { ...candidate, commit_id: randomUUID(), correlation: { ...candidate.correlation, operation_id: randomUUID() } };
    expect(claimed.fork().prepare(snapshotBusinessCommit(stale, true)).status).toBe(WriteStatus.Rejected);
    expect(copy.readDevice(before.device.entity_id)).toEqual(before.device);
    for (const inventory of before.inventories) expect(copy.readInventory(inventory.entity_id)).toEqual(inventory);
  });

  it("同步前保持原Accepted，排队旧候选换身份仍拒绝", async () => {
    const env = await createTitrationInspectionStore(), before = env.current(), first = draft(env), second = draft(env), entered = gate(), released = gate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.commit(first);
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Inspection did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(env.current()).toEqual(before); const queued = env.writer.commit(second); released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      const after = env.current(), bytes = Buffer.from(env.files.bytes);
      expect((await queued).status).toBe(WriteStatus.Rejected); expect(env.current()).toEqual(after); expect(env.files.bytes).toEqual(bytes); replay(env);
    } finally { released.release(); await pending; }
  });

  it("sync故障保留原任务与物理状态并冻结后续写入", async () => {
    const env = await createTitrationInspectionStore(), before = env.current(), candidate = draft(env);
    env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
      message: "Injected titration inspection failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.StorageFault); expect(env.current()).toEqual(before); expect(env.writer.status().fault).not.toBeNull();
    const bytes = Buffer.from(env.files.bytes);
    expect((await env.writer.commit({ ...candidate, commit_id: randomUUID() })).status).toBe(WriteStatus.StorageFault);
    expect(env.current()).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    expect(records(env).some(record => record.event_type === JournalEventType.SendIntent)).toBe(false);
  });

  it("合法Schema的进度、预算、会话、固定资源、暂停及设备版本篡改在持久化状态和合法hash重放拒绝", async () => {
    const env = await createTitrationInspectionStore(), candidate = draft(env), before = env.current(), bytes = Buffer.from(env.files.bytes);
    const edits: readonly ((copy: TitrationInspectionDraft) => void)[] = [
      copy => { Reflect.set(copy.changes[0].replacement.value.progress!, "stage", TitrationStage.Target); },
      copy => { Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "reserved_steps", "1"); },
      copy => { Reflect.set(copy.changes[0].replacement.value.progress!, "vision_session_id", randomUUID()); },
      copy => {
        const resources = copy.changes[0].replacement.value.acceptance_resources!, project = resources.projects[0]!;
        Reflect.set(project.content, "notes", "different accepted project");
        Reflect.set(project, "content_hash", createHash("sha256").update(canonicalJson(project.content)).digest("hex"));
        expect(analyzeTaskAcceptanceResources(before.task.value.plan, before.task.value.snapshot, resources, createDefaultPlanLimits()).valid).toBe(true);
      },
      copy => {
        const value = copy.changes[0].replacement.value; Reflect.set(value, "status", TaskStatus.Paused);
        Reflect.set(value, "pause", { pause_id: copy.payload.pause_id, action_id: copy.correlation.action_id, reason: PauseReason.PreconditionFailed,
          locked: false, required_items: [], reconciliation_id: null, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] });
      },
      copy => { Reflect.set(copy.payload, "expected_device_version", copy.payload.expected_device_version + 1); },
    ];
    for (const edit of edits) {
      const altered = structuredClone(candidate); edit(altered); expect(createValidator(TitrationInspectionDraftSchema)(altered).valid).toBe(true);
      expect((await env.writer.commit(altered)).status).toBe(WriteStatus.Rejected); expect(env.current()).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, altered);
    }
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
  });

  it("正式recovery后Interrupted拒绝旧候选，即使调整为当前版本仍拒绝", async () => {
    const env = await createTitrationInspectionStore(), stale = draft(env), source = replay(env), files = new MemoryJournalFiles(), segment = randomUUID(), instance = randomUUID();
    const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
      storage_epoch: 2, service_instance_id: instance, segment_id: segment, enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
    expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.input.now_ms })).status).toBe(WriteStatus.Durable);
    const task = writer.readTask(env.input.task.entity_id)!, device = writer.readDevice(env.input.device.entity_id)!, bytes = Buffer.from(files.bytes);
    expect(task.value.status).toBe(TaskStatus.Interrupted); expect(device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown);
    expect((await writer.commit({ ...stale, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected);
    const adjusted = structuredClone(stale); Reflect.set(adjusted, "commit_id", randomUUID()); Reflect.set(adjusted.correlation, "operation_id", randomUUID());
    Reflect.set(adjusted.changes[0], "expected_version", task.version); Reflect.set(adjusted.changes[0].replacement, "version", task.version + 1);
    Reflect.set(adjusted.changes[0].replacement.value, "task_version", task.value.task_version + 1); Reflect.set(adjusted.payload, "expected_device_version", device.version);
    expect(createValidator(TitrationInspectionDraftSchema)(adjusted).valid).toBe(true);
    expect((await writer.commit(adjusted)).status).toBe(WriteStatus.Rejected);
    expect(writer.readTask(task.entity_id)).toEqual(task); expect(writer.readDevice(device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    for (const inventory of env.current().inventories) expect(writer.readInventory(inventory.entity_id)).toEqual(inventory);
    const checked = replay(env);
    for (const line of files.bytes.toString("utf8").trimEnd().split("\n")) checked.consumeLine(Buffer.from(`${line}\n`), segment);
    const boundary = checked.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = adjusted;
    const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
      prev_record_hash: boundary.record_hash, event_id: randomUUID(), service_instance_id: instance, segment_id: segment, recorded_at: new Date().toISOString() });
    expect(() => checked.consumeLine(encoded.bytes, segment)).toThrow(); expect(checked.status().last_verified_boundary).toEqual(boundary);
    expect(checked.readTask(task.entity_id)).toEqual(task); expect(checked.readDevice(device.entity_id)).toEqual(device);
  });
});
