import { journalRecords } from "../fixtures/journal-records.js";
import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import { TitrationIntakeDraftSchema, TitrationIntakeRecordSchema, TitrationLifecycleOperation } from "../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationIntakeDraft } from "../../../contracts/src/titration-lifecycle-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { prepareTitrationIntakeCommit } from "../../src/application/tasks/titration/titration-intake-commit.js";
import { analyzeTaskAcceptanceResources } from "../../src/domain/task-acceptance-resources.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createTitrationIntakeAcceptedInput, createTitrationIntakeStore as setup, replayTitrationIntake as replay } from "../fixtures/titration-intake.js";

type Environment = Awaited<ReturnType<typeof setup>>;
function draft(env: Environment, input = env.current()): TitrationIntakeDraft {
  const parent = input.task.value.progress; if (!parent) throw new Error("Current titration required.");
  return prepareTitrationIntakeCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent.node_id, transfer_node_id: randomUUID(),
    correlation: { request_id: randomUUID(), unit_id: randomUUID(), communication_generation: randomUUID(), pico_request_id: 9, member_index: 1 } });
}
function progress(candidate: TitrationIntakeDraft) {
  const parent = candidate.changes[0].replacement.value.progress;
  if (parent?.action !== ActionType.Titrate || parent.completed) throw new Error("Titration progress required.");
  return parent;
}
function records(env: Environment) { return journalRecords(env.files.bytes); }
function expectReplay(env: Environment) {
  const source = replay(env), current = env.current();
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
  return source;
}
function rejectReplay(env: Environment, candidate: TitrationIntakeDraft) {
  const source = expectReplay(env), boundary = source.status().last_verified_boundary!, before = env.current(), { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
    prev_record_hash: boundary.record_hash, event_id: randomUUID(), service_instance_id: env.instance, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(createValidator(TitrationIntakeRecordSchema)(JSON.parse(Buffer.from(encoded.bytes).toString("utf8"))).valid).toBe(true);
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
  for (const inventory of before.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

describe("滴定首次来源准备提交", () => {
  it("真实Inspect后仅发布单任务Source/Lift，物理状态和预算原值且零发送", async () => {
    const env = await setup(createTitrationIntakeAcceptedInput("1", "2")), before = env.current(), candidate = draft(env), count = records(env).length;
    expect(createValidator(TitrationIntakeDraftSchema)(candidate).valid).toBe(true);
    expect(candidate.payload).toMatchObject({ operation: TitrationLifecycleOperation.PrepareIntake, action_result: null, device_id: before.device.entity_id,
      expected_device_version: before.device.version, inventory_id: fixtureId(41), expected_inventory_version: 1, parent_node_id: before.task.value.progress?.node_id, now_ms: before.now_ms });
    expect(candidate.correlation).toMatchObject({ task_id: before.task.entity_id, action_id: before.task.value.action_ids[0] });
    for (const name of ["unit_id", "communication_generation", "pico_request_id", "member_index"]) expect(candidate.correlation).not.toHaveProperty(name);
    expect(candidate.input_event_ids).toEqual([]); expect(candidate.settlement_keys).toEqual([]);
    expect(candidate.changes).toHaveLength(1); expect(candidate.changes[0].entity_kind).toBe(EntityKind.Task);
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
    const after = env.current(), added = records(env).slice(count);
    expect(after.task).toEqual(candidate.changes[0].replacement); expect(after.task.value.progress).toMatchObject({ stage: TitrationStage.Source, node_index: 2,
      budget_nl: "575", used_steps: "0", reserved_steps: "0", dose_epoch: null, active_segment: null, refill_request: null, final_review: null,
      transfer_progress: { stage: TransferStage.Lift, selected_steps: "199999", source_id: fixtureId(41), batch_id: fixtureId(51) } });
    expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources);
    expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
    expect(added).toHaveLength(1); expect(added[0]).toMatchObject({ event_type: JournalEventType.TitrationLifecycleCommitted, payload: { changes: candidate.changes } });
    expect(createValidator(TitrationIntakeRecordSchema)(added[0]).valid).toBe(true);
    expect(records(env).some(record => record.event_type === JournalEventType.SendIntent || record.event_type === JournalEventType.DeviceObservation)).toBe(false);
    expectReplay(env);
  });

  it("AlreadyCommitted返回完整原回执，同commit不同内容拒绝", async () => {
    const env = await setup(), candidate = draft(env), first = await env.writer.commit(candidate);
    expect(first.status).toBe(WriteStatus.Durable); if (first.status !== WriteStatus.Durable) throw new Error("Durable intake required.");
    const bytes = Buffer.from(env.files.bytes), before = env.current();
    expect(await env.writer.commit(candidate)).toEqual({ status: WriteStatus.AlreadyCommitted, commit_id: candidate.commit_id, receipt: first.receipt });
    const changed = { ...candidate, correlation: { ...candidate.correlation, request_id: randomUUID() } };
    expect(createValidator(TitrationIntakeDraftSchema)(changed).valid).toBe(true); expect((await env.writer.commit(changed)).status).toBe(WriteStatus.Rejected);
    expect(env.files.bytes).toEqual(bytes); expect(env.current()).toEqual(before);
  });

  it("同步前Source原值可见，排队旧准备仅首个发布", async () => {
    const env = await setup(), before = env.current(), first = draft(env), second = draft(env), entered = gate(), released = gate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; }; const pending = env.writer.commit(first);
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Intake did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(env.current()).toEqual(before); const queued = env.writer.commit(second); released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      const after = env.current(), bytes = Buffer.from(env.files.bytes);
      expect((await queued).status).toBe(WriteStatus.Rejected); expect(env.current()).toEqual(after); expect(env.files.bytes).toEqual(bytes); expectReplay(env);
    } finally { released.release(); await pending; }
  });

  it("Inspect和PrepareIntake完整重放及fork保留重算和幂等，副本发布隔离原索引", async () => {
    const env = await setup(), before = env.current(), candidate = draft(env), source = expectReplay(env), boundary = source.status().last_verified_boundary!;
    const state = SimulationJournalReplay.takeRecoveryState(source.finalizeForRecovery(), 2, boundary, randomUUID()).business, copy = state.fork();
    const prepared = copy.prepare(snapshotBusinessCommit(candidate, true)); expect(prepared.status).toBe(BusinessCommitPreparationStatus.Ready);
    if (prepared.status !== BusinessCommitPreparationStatus.Ready) throw new Error("Prepared fork required.");
    const committed = await env.writer.commit(candidate); expect(committed.status).toBe(WriteStatus.Durable);
    if (committed.status !== WriteStatus.Durable) throw new Error("Durable intake required.");
    prepared.publish(committed.receipt);
    expect(copy.readTask(before.task.entity_id)).toEqual(env.current().task); expect(state.readTask(before.task.entity_id)).toEqual(before.task);
    expect(state.fork().prepare(snapshotBusinessCommit(candidate, true)).status).toBe(BusinessCommitPreparationStatus.Ready);
    expect(records(env).filter(record => record.event_type === JournalEventType.TitrationLifecycleCommitted).map(record => record.payload.operation))
      .toEqual([TitrationLifecycleOperation.Inspect, TitrationLifecycleOperation.PrepareIntake]);
    const rebuilt = expectReplay(env), claimed = SimulationJournalReplay.takeRecoveryState(rebuilt.finalizeForRecovery(), 2, rebuilt.status().last_verified_boundary, randomUUID()).business;
    expect(claimed.fork().prepare(snapshotBusinessCommit(candidate, true))).toEqual({ status: WriteStatus.AlreadyCommitted,
      commit_id: candidate.commit_id, receipt: { ...committed.receipt, storage_epoch: 2 } });
    expect(claimed.fork().prepare(snapshotBusinessCommit({ ...candidate, commit_id: randomUUID() }, true)).status).toBe(WriteStatus.Rejected);
    expect(copy.readDevice(before.device.entity_id)).toEqual(before.device);
    for (const inventory of before.inventories) expect(copy.readInventory(inventory.entity_id)).toEqual(inventory);
  });

  it("合法Schema与合法hash的选量、预算、会话、资源及库存版本篡改拒绝且不推进重放边界", async () => {
    const env = await setup(), candidate = draft(env), before = env.current(), bytes = Buffer.from(env.files.bytes);
    const edits: readonly ((copy: TitrationIntakeDraft) => void)[] = [
      copy => { Reflect.set(progress(copy).transfer_progress!, "selected_steps", "23"); },
      copy => { Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "reserved_steps", "1"); },
      copy => { Reflect.set(progress(copy), "used_steps", "1"); },
      copy => { Reflect.set(progress(copy), "vision_session_id", randomUUID()); },
      copy => {
        const resources = copy.changes[0].replacement.value.acceptance_resources!, project = resources.projects[0]!;
        Reflect.set(project.content, "notes", "different accepted project");
        Reflect.set(project, "content_hash", createHash("sha256").update(canonicalJson(project.content)).digest("hex"));
        expect(analyzeTaskAcceptanceResources(before.task.value.plan, before.task.value.snapshot, resources, createDefaultPlanLimits()).valid).toBe(true);
      },
      copy => { Reflect.set(progress(copy).dependency_versions.sources[0]!, "inventory_version", 2); },
      copy => { Reflect.set(copy.payload, "expected_inventory_version", 2); },
      copy => { Reflect.set(copy.payload, "expected_device_version", copy.payload.expected_device_version + 1); },
      copy => { Reflect.set(copy.payload, "parent_node_id", randomUUID()); },
    ];
    for (const edit of edits) {
      const altered = structuredClone(candidate); edit(altered); expect(createValidator(TitrationIntakeDraftSchema)(altered).valid).toBe(true);
      expect((await env.writer.commit(altered)).status).toBe(WriteStatus.Rejected); expect(env.current()).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, altered);
    }
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable); expectReplay(env);
  });

  it("同版本读取副本伪造库存仍由持久化状态当前库存重算拒绝", async () => {
    const env = await setup(), before = env.current(), input = env.current(), inventory = input.inventories.find(value => value.entity_id === fixtureId(41))!;
    Reflect.set(inventory.value, "remaining", { numerator: "25", denominator: "1" }); const forged = draft(env, input), bytes = Buffer.from(env.files.bytes);
    expect(progress(forged).transfer_progress?.selected_steps).toBe("1"); expect(createValidator(TitrationIntakeDraftSchema)(forged).valid).toBe(true);
    expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(env.current()).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, forged);
    expect((await env.writer.commit(draft(env))).status).toBe(WriteStatus.Durable); expectReplay(env);
  });

  it("sync故障保留Source与物理状态并冻结后续写入", async () => {
    const env = await setup(), before = env.current(), candidate = draft(env);
    env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
      message: "Injected titration intake failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.StorageFault); expect(env.current()).toEqual(before); expect(env.writer.status().fault).not.toBeNull();
    const bytes = Buffer.from(env.files.bytes);
    expect((await env.writer.commit({ ...candidate, commit_id: randomUUID() })).status).toBe(WriteStatus.StorageFault);
    expect(env.current()).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    expect(records(env).some(record => record.event_type === JournalEventType.SendIntent)).toBe(false);
  });
});
