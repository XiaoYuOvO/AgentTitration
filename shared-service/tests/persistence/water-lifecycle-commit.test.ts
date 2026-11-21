import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WaterLifecycleOperation } from "../../../contracts/src/water-lifecycle-commit.js";
import type { WaterBatchDraft, WaterCompletionDraft, WaterLifecycleDraft } from "../../../contracts/src/water-lifecycle-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { TaskCommitOperation, TaskCommitPhase } from "../../../contracts/src/task-commit.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { WaterBatchDecisionKind } from "../../src/application/tasks/transfer/water-lifecycle-types.js";
import { prepareWaterBatchCommit, completeWaterTaskCommit } from "../../src/application/tasks/transfer/water-lifecycle-draft.js";
import { WaterDispenseDriver } from "../../src/application/tasks/transfer/water-dispense-driver.js";
import { WaterDispenseExecutionStatus } from "../../src/application/tasks/transfer/water-dispense-execution.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

async function setup(worker = false, zero = false) {
  return waterPositionRuntime(worker, { prepare_valve: true, syringe_position: 100, water_entry: true,
    ...(zero ? { z: 0, target_xy: true, missing_versions: true } : {}) });
}
type Environment = Awaited<ReturnType<typeof setup>>;
function records(env: Environment) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function prepare(env: Environment): WaterBatchDraft {
  const decision = prepareWaterBatchCommit(env.current(), { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: fixtureId(202), transfer_node_id: fixtureId(210), correlation: {} });
  if (decision.kind !== WaterBatchDecisionKind.Prepared) throw new Error("Prepared water unavailable."); return decision.draft;
}
async function finished(zero = false) {
  const env = await setup(true, zero);
  try {
    expect((await env.writer.commit(prepare(env))).status).toBe(WriteStatus.Durable);
    const driver = new WaterDispenseDriver({ ...env.options, next_id: randomUUID });
    const outcome = await driver.execute({ task_id: env.input.task.entity_id, expected_task_version: env.current().task.value.task_version,
      identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) }, correlation: {} });
    if (outcome.status !== WaterDispenseExecutionStatus.Succeeded) throw new Error(`Water drive failed: ${JSON.stringify({ outcome, driver: driver.status() })}`);
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
function completion(env: Environment): WaterCompletionDraft {
  const anchor = records(env).filter(record => record.event_type === JournalEventType.EffectCommitted && (record.payload.operation === SimulationEffectOperation.PositionAdvance
    || (record.payload.operation === SimulationEffectOperation.Position && record.payload.phase === EffectCommitPhase.Settle))).at(-1);
  if (!anchor) throw new Error("Position anchor unavailable.");
  return completeWaterTaskCommit(env.current(), { commit_id: randomUUID(), operation_id: randomUUID(), completion_event_id: randomUUID(),
    position_operation_id: anchor.correlation.operation_id, position_commit_id: anchor.payload.commit_id, correlation: {} });
}
function replay(env: Environment) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  return source;
}
function views(env: Environment) { return { task: env.current().task, device: env.current().device, inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)) }; }
function encoded(env: Environment, draft: WaterLifecycleDraft, event_id: string) {
  const boundary = replay(env).status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = draft;
  return env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
    prev_record_hash: boundary.record_hash, event_id, service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
}
function expectReplayReject(env: Environment, draft: WaterLifecycleDraft) {
  const source = replay(env), before = [source.readTask(env.input.task.entity_id), source.readDevice(env.input.device.entity_id)], boundary = source.status().last_verified_boundary;
  const bytes = encoded(env, draft, draft.payload.operation === WaterLifecycleOperation.Complete ? draft.payload.completion_event_id : randomUUID()).bytes;
  expect(() => source.consumeLine(bytes, env.segment)).toThrow("Water lifecycle does not match");
  expect([source.readTask(env.input.task.entity_id), source.readDevice(env.input.device.entity_id)]).toEqual(before); expect(source.status().last_verified_boundary).toEqual(boundary);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null, message: "Injected failure.", write_outcome: WriteOutcome.Uncertain };
describe("加水生命周期提交与重放", { timeout: 60_000 }, () => {
  it.each([false, true])("空进度准备、真实排液和父完成绑定实际事件并重放（零位移=%s）", async zero => {
    const env = await finished(zero);
    try {
      const before = views(env), draft = completion(env), result = await env.writer.commit(draft);
      expect(result.status).toBe(WriteStatus.Durable); if (result.status !== WriteStatus.Durable) throw new Error("Completion unavailable.");
      expect(result.receipt.event_id).toBe(draft.payload.completion_event_id);
      const after = views(env); expect(after.task.value.status).toBe(TaskStatus.Succeeded); expect(after.task.value.budgets[0]).toMatchObject({ used_steps: "100", reserved_steps: "0" });
      expect(after.device.value.liquid_path.last_completed_action?.event_id).toBe(result.receipt.event_id);
      expect(after.device.value.liquid_path.skip_basis?.evidence_ids).toEqual([result.receipt.event_id]);
      const saved = records(env).at(-1); expect(saved.event_id).toBe(saved.payload.completion_event_id); expect(saved.payload.action_result.evidence_ids).toEqual([saved.event_id]);
      expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents); expect(after.inventories).toEqual(before.inventories);
      const source = replay(env); expect(source.readTask(after.task.entity_id)).toEqual(after.task); expect(source.readDevice(after.device.entity_id)).toEqual(after.device);
      const bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
      expect(records(env).find(record => record.event_type === JournalEventType.WaterLifecycleCommitted).payload.changes[0].replacement.value.progress.stage).toBe("target");
    } finally { await env.port.close(); }
  }, 60000);
  it.each([WaterLifecycleOperation.Prepare, WaterLifecycleOperation.Complete])("%s 同步前旧值可见，同步后原子发布", async operation => {
    const env = operation === WaterLifecycleOperation.Prepare ? await setup() : await finished(), entered = gate(), released = gate();
    try {
      const draft = operation === WaterLifecycleOperation.Prepare ? prepare(env) : completion(env), before = views(env);
      env.files.beforeSync = async () => { entered.release(); await released.promise; }; const pending = env.writer.commit(draft);
      await entered.promise; expect(views(env)).toEqual(before); released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      expect(env.current().task).toEqual(draft.changes[0].replacement);
      if (draft.payload.operation === WaterLifecycleOperation.Prepare) expect(env.current().device).toEqual(before.device);
      else expect(env.current().device).toEqual(draft.changes[1]?.replacement);
    } finally { released.release(); await env.port.close(); }
  });
  it.each([WaterLifecycleOperation.Prepare, WaterLifecycleOperation.Complete])("%s 同步失败保留原实体", async operation => {
    const env = operation === WaterLifecycleOperation.Prepare ? await setup() : await finished();
    try {
      const draft = operation === WaterLifecycleOperation.Prepare ? prepare(env) : completion(env), before = views(env); env.files.syncFault = syncFault;
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
    } finally { await env.port.close(); }
  });
  it("准备从私存拒绝预算、本批量、设备版本和父节点篡改，合法哈希同样拒绝", async () => {
    const env = await setup();
    try {
      const draft = prepare(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      const edits = [(copy: WaterBatchDraft) => Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "reserved_steps", "99"),
        (copy: WaterBatchDraft) => Reflect.set(copy.changes[0].replacement.value.progress!, "batch_steps", "99"),
        (copy: WaterBatchDraft) => Reflect.set(copy.payload, "expected_device_version", copy.payload.expected_device_version + 1),
        (copy: WaterBatchDraft) => Reflect.set(copy.payload, "parent_node_id", fixtureId(2500))];
      for (const edit of edits) { const copy = structuredClone(draft); edit(copy); expect((await env.writer.commit(copy)).status).toBe(WriteStatus.Rejected);
        expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expectReplayReject(env, copy); }
    } finally { await env.port.close(); }
  });
  it("闭合 Schema 拒绝额外字段及原生关联", async () => {
    const env = await setup();
    try {
      const draft = prepare(env), bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit({ ...draft, extra: true } as typeof draft)).status).toBe(WriteStatus.Rejected);
      expect((await env.writer.commit({ ...draft, correlation: { ...draft.correlation, unit_id: randomUUID() } })).status).toBe(WriteStatus.Rejected);
      expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  });
  it("不足 1 脉冲时只返回取液要求，初始进度保持未发布", async () => {
    const env = await setup();
    try {
      const input = env.current(), path = input.device.value.liquid_path, before = views(env);
      if (path.knowledge !== StateCertainty.Known) throw new Error("Known path unavailable.");
      const decision = prepareWaterBatchCommit({ ...input, device: { ...input.device, value: { ...input.device.value, liquid_path: { ...path,
        syringe_contents: { ...path.syringe_contents, value: { ...path.syringe_contents.value, volume_nl: { numerator: "0", denominator: "1" } } } } } } },
        { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: fixtureId(202), transfer_node_id: fixtureId(210), correlation: {} });
      expect(decision).toEqual({ kind: WaterBatchDecisionKind.IntakeRequired }); expect(views(env)).toEqual(before); expect(env.current().task.value.progress).toBeNull();
    } finally { await env.port.close(); }
  });
  it("旧准备排队后不能重复占用预算", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      const first = prepare(env), stale = prepare(env); env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = env.writer.commit(first); await entered.promise; const queued = env.writer.commit(stale); released.release();
      expect((await pending).status).toBe(WriteStatus.Durable); const bytes = Buffer.from(env.files.bytes);
      expect((await queued).status).toBe(WriteStatus.Rejected); expect(env.current().task.value.budgets[0]?.reserved_steps).toBe("100"); expect(env.files.bytes).toEqual(bytes);
    } finally { released.release(); await env.port.close(); }
  });
  it("错误定位关联、余量和完成依据均不能完成，重放沿用私存重算", async () => {
    const env = await finished();
    try {
      const draft = completion(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      const edits = [(copy: WaterCompletionDraft) => Reflect.set(copy.payload, "position_commit_id", fixtureId(2500)),
        (copy: WaterCompletionDraft) => Reflect.set(copy.changes[1].replacement.value.liquid_path.syringe_contents.value!.volume_nl, "numerator", "1"),
        (copy: WaterCompletionDraft) => Reflect.set(copy.changes[1].replacement.value.liquid_path.last_completed_action!, "event_id", fixtureId(2500)),
        (copy: WaterCompletionDraft) => Reflect.set(copy.payload, "completion_event_id", fixtureId(2500))];
      for (const edit of edits) { const copy = structuredClone(draft); edit(copy); expect((await env.writer.commit(copy)).status).toBe(WriteStatus.Rejected);
        expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expectReplayReject(env, copy); }
      expect(() => encoded(env, draft, fixtureId(2500))).toThrow();
    } finally { await env.port.close(); }
  });
  it("定位身份正确但快照已过期时，新的当前完成候选仍被拒绝", async () => {
    const env = await finished();
    try {
      const task = env.current().task, replacement = { ...task, version: task.version + 1, value: { ...task.value,
        task_version: task.value.task_version + 1, progress_seq: task.value.progress_seq + 1, updated_at: new Date(Date.parse(task.value.updated_at) + 1).toISOString() } };
      expect((await env.writer.commit({ event_type: JournalEventType.EffectCommitted, commit_id: randomUUID(), correlation: { task_id: task.entity_id, operation_id: randomUUID() },
        input_event_ids: [], settlement_keys: [], changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement }],
        payload: { operation: TaskCommitOperation.Advance, phase: TaskCommitPhase.Progress, action_result: null } })).status).toBe(WriteStatus.Durable);
      const draft = completion(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      expect(draft.changes[0].expected_version).toBe(replacement.version);
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
      expectReplayReject(env, draft);
    } finally { await env.port.close(); }
  });
  it("完成后不同提交身份不能再次结束动作", async () => {
    const env = await finished();
    try {
      const draft = completion(env); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
      const bytes = Buffer.from(env.files.bytes), before = views(env);
      expect((await env.writer.commit({ ...draft, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  });
  it("完成阶段索引交接隔离，正式恢复拒绝旧完成", async () => {
    const env = await finished();
    try {
      const draft = completion(env), source = replay(env), boundary = source.status().last_verified_boundary!;
      const fork = SimulationJournalReplay.claimRecoveryState(source.sealForRecovery(), 2, boundary, fixtureId(2700));
      const prepared = fork.business.prepare(snapshotBusinessCommit(draft, true)); expect(prepared.status).toBe(BusinessCommitPreparationStatus.Ready);
      if (prepared.status !== BusinessCommitPreparationStatus.Ready) throw new Error("Copied completion unavailable.");
      prepared.publish({ event_id: draft.payload.completion_event_id, record_seq: boundary.record_seq + 1, record_hash: "a".repeat(64), segment_id: fixtureId(2700), storage_epoch: 2 });
      expect(fork.business.readTask(env.input.task.entity_id)?.value.status).toBe(TaskStatus.Succeeded); expect(env.current().task.value.status).toBe(TaskStatus.Running);
      const recovery = replay(env).sealForRecovery(), files = new MemoryJournalFiles();
      const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: recovery.status().last_verified_boundary,
        storage_epoch: 2, enable_simulation_commits: true, recovery_source: recovery, service_instance_id: fixtureId(2701), segment_id: fixtureId(2702) });
      expect((await writer.commitRecovery({ recovery_event_id: fixtureId(2703), commit_id: fixtureId(2704), operation_id: fixtureId(2705), now_ms: Date.now() })).status).toBe(WriteStatus.Durable);
      const before = [writer.readTask(env.input.task.entity_id), writer.readDevice(env.input.device.entity_id)], bytes = Buffer.from(files.bytes);
      expect((await writer.commit(draft)).status).toBe(WriteStatus.Rejected);
      expect([writer.readTask(env.input.task.entity_id), writer.readDevice(env.input.device.entity_id)]).toEqual(before); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  });
  it("恢复交接保留准备预算，正式恢复后拒绝旧准备", async () => {
    const env = await setup();
    try {
      const draft = prepare(env); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
      const source = replay(env), boundary = source.status().last_verified_boundary!, fork = SimulationJournalReplay.claimRecoveryState(source.sealForRecovery(), 2, boundary, fixtureId(2600));
      expect(fork.business.prepare(snapshotBusinessCommit(draft, true)).status).toBe(WriteStatus.AlreadyCommitted);
      const replayed = replay(env), recovery = replayed.sealForRecovery(), files = new MemoryJournalFiles();
      const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: recovery.status().last_verified_boundary,
        storage_epoch: 2, enable_simulation_commits: true, recovery_source: recovery, service_instance_id: fixtureId(2601), segment_id: fixtureId(2602) });
      expect((await writer.commitRecovery({ recovery_event_id: fixtureId(2603), commit_id: fixtureId(2604), operation_id: fixtureId(2605), now_ms: Date.now() })).status).toBe(WriteStatus.Durable);
      expect(writer.readTask(env.input.task.entity_id)?.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: [{ reserved_steps: "100", used_steps: "0" }] });
      const before = [writer.readTask(env.input.task.entity_id), writer.readDevice(env.input.device.entity_id)], bytes = Buffer.from(files.bytes);
      expect((await writer.commit({ ...draft, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected);
      expect([writer.readTask(env.input.task.entity_id), writer.readDevice(env.input.device.entity_id)]).toEqual(before); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  });
});
