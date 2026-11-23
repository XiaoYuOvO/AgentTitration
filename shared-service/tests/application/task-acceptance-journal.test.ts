import { JournalTestProjection } from "../fixtures/journal-records.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { createFixtureJournalCodec } from "../fixtures/journal-codec.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { describe, expect, it } from "vitest";
import { LocalTaskControlRecordSchema, LocalTaskProgressRecordSchema, TaskAcceptedRecordSchema, TaskBusinessRecordSchema } from "../../../contracts/src/task-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { ActionDecisionRegistry } from "../../src/application/actions/decision/index.js";
import { LocalTaskRunner } from "../../src/application/tasks/actions/local-task-runner.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import type { FixtureRecordValidator as RecordValidator } from "../fixtures/journal-codec.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationSnapshot } from "../../src/infrastructure/simulation/snapshot-fixture.js";
import { prepareTaskAcceptance } from "../../src/infrastructure/simulation/task-acceptance.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

const context = (count = 2) => ({ task_id: fixtureId(203), action_ids: Array.from({ length: count }, (_, i) => fixtureId(201 + i)),
  commit_id: fixtureId(3000), correlation: { purpose: ClientPurpose.Mcp, task_id: fixtureId(203), operation_id: fixtureId(2000) }, now_ms: 1000 });
const original = { move_list: [{ action: ActionType.Wait, seconds: 1 }, { action: ActionType.Wait, seconds: 2 }] };
const selected = createSimulationSnapshot();
function setup() {
  const files = new MemoryJournalFiles(), clock = { now_ms: 1000 };
  const codec = createFixtureJournalCodec(new Map<JournalEventType, RecordValidator>([
    [JournalEventType.TaskAccepted, createValidator(TaskAcceptedRecordSchema)],
    [JournalEventType.TaskControlCommitted, createValidator(LocalTaskControlRecordSchema)],
    [JournalEventType.EffectCommitted, createValidator(LocalTaskProgressRecordSchema)],
  ]));
  let event = 0;
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, service_instance_id: fixtureId(5000), segment_id: fixtureId(5001),
    initial_offset: 0, last_durable_boundary: null, storage_epoch: 1, enable_local_task_commits: true,
    event_id: () => fixtureId(6000 + ++event), recorded_at: () => new Date(clock.now_ms).toISOString() });
  return { files, clock, writer, codec };
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("原始等待计划到权威任务日志", () => {
  it("候选不写入，同步完成后才公开任务，再执行两条等待", async () => {
    const h = setup();
    const draft = prepareTaskAcceptance({ submitted_plan: original, snapshot: selected, context: context() });
    expect(h.files.calls).toEqual([]);
    expect(h.writer.readTask(fixtureId(203))).toBeNull();
    const entered = deferred(), allowSync = deferred();
    h.files.beforeSync = async () => { entered.resolve(); await allowSync.promise; };
    const pending = h.writer.commit(draft);
    await entered.promise;
    expect(h.writer.readTask(fixtureId(203))).toBeNull();
    expect(h.writer.status().last_durable_boundary).toBeNull();
    allowSync.resolve();
    expect((await pending).status).toBe("durable");
    h.files.beforeSync = null;
    const initial = h.writer.readTask(fixtureId(203));
    if (initial === null) throw new Error("受理同步后缺少任务。");
    expect(initial).toEqual(draft.changes[0].replacement);
    expect(initial).not.toBe(draft.changes[0].replacement);
    const accepted = draft.changes[0].replacement.value;
    expect(h.writer.peekTask(initial.entity_id)?.value.snapshot).toBe(accepted.snapshot);
    const registry = new ActionDecisionRegistry();
    const runner = new LocalTaskRunner({ initial_task: initial, registry, commits: h.writer, context: () => createActionContext(h.clock.now_ms),
      storage: () => { const status = h.writer.status(); return { writable: status.fault === null, storage_epoch: status.storage_epoch }; } });
    for (const [index, now_ms] of [1000, 1000, 2000, 2000, 4000].entries()) {
      h.clock.now_ms = now_ms;
      const response = await runner.execute({ operation: { kind: TaskCommitOperation.Advance, node_id: fixtureId(4100 + index) }, commit_id: fixtureId(3100 + index),
        correlation: { task_id: fixtureId(203), operation_id: fixtureId(2100 + index) } });
      expect(response.status).toBe("published");
      const published = h.writer.peekTask(initial.entity_id);
      expect(published?.value.plan).toBe(accepted.plan);
      expect(published?.value.acceptance_resources).toBe(accepted.acceptance_resources);
    }
    expect(h.writer.readTask(fixtureId(203))).toMatchObject({ version: 6, value: { status: "succeeded", task_version: 3, progress_seq: 4 } });
    const lines = Buffer.from(h.files.bytes).toString("utf8").trimEnd().split("\n");
    let previous = { record_seq: 0, record_hash: GENESIS_HASH };
    const projection = new JournalTestProjection();
    const log = lines.map((line) => {
      const record = h.codec.verifyLine(Buffer.from(`${line}\n`, "utf8"), previous);
      previous = { record_seq: record.record_seq, record_hash: record.record_hash };
      const checked = createValidator(TaskBusinessRecordSchema)(projection.read(line));
      if (!checked.valid) throw new Error("业务日志结构无效。");
      return checked.value;
    });
    expect(log.map((record) => record.event_type)).toEqual([JournalEventType.TaskAccepted, "task_control_committed", "effect_committed",
      "effect_committed", "effect_committed", "task_control_committed"]);
    expect(log[0]?.payload).toMatchObject({ submitted_plan: original, changes: [{ replacement: initial }] });
    expect(log[3]?.payload.action_result?.progress.action_id).toBe(fixtureId(201));
    expect(log[5]?.payload.action_result?.progress.action_id).toBe(fixtureId(202));
  });
  it("相同候选重试保留原回执，内容和创建冲突不追加日志", async () => {
    const h = setup(), draft = prepareTaskAcceptance({ submitted_plan: original, snapshot: selected, context: context() });
    const first = await h.writer.commit(draft);
    expect(first.status).toBe("durable");
    expect(await h.writer.commit(draft)).toMatchObject({ status: "already_committed", commit_id: context().commit_id });
    const changed = prepareTaskAcceptance({ submitted_plan: original, snapshot: selected, context: { ...context(), now_ms: 1001 } });
    expect(await h.writer.commit(changed)).toMatchObject({ status: "rejected", code: "identity_conflict" });
    expect(await h.writer.commit({ ...draft, commit_id: fixtureId(3900) })).toMatchObject({ status: "rejected", code: "version_conflict" });
    expect(h.files.calls).toEqual(["append", "sync"]);
  });
  it("计划、执行能力和快照错误均在提交前拒绝", async () => {
    const h = setup();
    const submit = async (submitted_plan: unknown, snapshot: unknown = selected) => h.writer.commit(prepareTaskAcceptance({ submitted_plan, snapshot, context: context() }));
    await expect(submit({ move_list: [{ action: ActionType.Wait, seconds: 0.0001 }, { action: ActionType.Wait, seconds: 1 }] }))
      .rejects.toMatchObject({ code: "INVALID_PLAN" });
    await expect(submit({ move_list: [{ action: ActionType.Start }, { action: ActionType.Wait, seconds: 1 }] })).rejects.toMatchObject({ code: "UNSUPPORTED_ACTION" });
    await expect(submit(original, { ...selected, content_hash: "0".repeat(64) })).rejects.toMatchObject({ code: "INVALID_SNAPSHOT" });
    expect(h.files.calls).toEqual([]);
    expect(h.writer.readTask(fixtureId(203))).toBeNull();
  });
  it("受理完整行同步失败时保持未公开并冻结重试", async () => {
    const h = setup(), draft = prepareTaskAcceptance({ submitted_plan: original, snapshot: selected, context: context() });
    h.files.syncFault = { operation: "file", phase: "sync", code: "test_sync_failed", platform_code: 112,
      message: "Injected sync failure.", write_outcome: WriteOutcome.Uncertain };
    expect(await h.writer.commit(draft)).toMatchObject({ status: "storage_fault", storage_epoch: 2, write_outcome: "uncertain" });
    expect(h.files.bytes.at(-1)).toBe(10);
    expect(h.writer.readTask(fixtureId(203))).toBeNull();
    expect(h.writer.status().last_durable_boundary).toBeNull();
    h.files.syncFault = null;
    expect((await h.writer.commit(draft)).status).toBe("storage_fault");
    expect(h.files.calls).toEqual(["append", "sync"]);
  });
});
