import { WriteRejectionCode } from "../../../contracts/src/journal.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { WriteStatus, WriteOutcome } from "../../../contracts/src/journal.js";
import { LocalTaskRunStatus } from "../../src/application/tasks/actions/local-task-runner.js";
import { describe, expect, it, vi } from "vitest";
import type { BusinessCommitDraft, CommitResult, DurableReceipt, StorageFault } from "../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import { ActionDecisionRegistry } from "../../src/application/actions/action-decision-registry.js";
import { LocalTaskRunner } from "../../src/application/tasks/actions/local-task-runner.js";
import type { LocalTaskRequest, LocalTaskRunnerOptions } from "../../src/application/tasks/actions/local-task-runner.js";
import type { LocalTaskPayload } from "../../../contracts/src/task-commit.js";
import type { LocalTaskOperation } from "../../src/application/tasks/actions/local-task-transition.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";

type Draft = BusinessCommitDraft<SimulationTaskEntity, LocalTaskPayload>;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
const receipt = (n = 1): DurableReceipt => ({ event_id: fixtureId(300 + n), record_seq: n,
  record_hash: n.toString(16).padStart(64, "0"), segment_id: fixtureId(300), storage_epoch: 1 });
const request = (operation: LocalTaskOperation, n = 1): LocalTaskRequest => ({
  operation, commit_id: fixtureId(400 + n), correlation: { purpose: ClientPurpose.Mcp, task_id: fixtureId(203), operation_id: fixtureId(700 + n) },
});
const advance = (n = 1) => request({ kind: TaskCommitOperation.Advance, node_id: fixtureId(202) }, n);
function setup(limit = 128) {
  const registry = new ActionDecisionRegistry();
  const clock = { now_ms: 1000 }, gate = { writable: true, storage_epoch: 1 };
  const commit = vi.fn<(draft: Draft) => Promise<CommitResult>>();
  commit.mockImplementation(async () => ({ status: WriteStatus.Durable, receipt: receipt(commit.mock.calls.length) }));
  const options: LocalTaskRunnerOptions = {
    initial_task: createActionContext().task, registry, commits: { commit }, storage: () => gate,
    context: () => createActionContext(clock.now_ms), max_pending: limit,
  };
  return { runner: new LocalTaskRunner(options), commit, options, clock, gate };
}

describe("本地等待任务串行提交", () => {
  it("刷盘前保留旧任务，刷盘后发布独立副本与单实体 CAS", async () => {
    const h = setup(), entered = deferred<void>(), durable = deferred<CommitResult>();
    h.commit.mockImplementationOnce(async () => { entered.resolve(); return durable.promise; });
    const original = h.runner.status().task;
    const pending = h.runner.execute(advance());
    await entered.promise;
    expect(h.runner.status()).toEqual({ task: original, pending: 1, blocked: false });
    const draft = h.commit.mock.calls[0]?.[0];
    expect(draft).toMatchObject({ event_type: "effect_committed", input_event_ids: [], settlement_keys: [],
      payload: { operation: "advance", phase: "progress", action_result: null },
      changes: [{ entity_kind: "task", entity_id: original.entity_id, expected_version: 1, replacement: { version: 2 } }] });
    durable.resolve({ status: WriteStatus.Durable, receipt: receipt() });
    const result = await pending;
    expect(result.status).toBe("published");
    expect(h.runner.status().task.value.progress).toMatchObject({ deadline_at: "1970-01-01T00:00:01.029Z" });
    const copy = h.runner.status().task;
    Reflect.set(copy.value, "status", "failed");
    expect(h.runner.status().task.value.status).toBe("running");
    if (result.status === LocalTaskRunStatus.Published) Reflect.set(result.task.value, "progress_seq", 999);
    expect(h.runner.status().task.value.progress_seq).toBe(1);
    expect((await h.runner.execute(advance(2))).status).toBe("unchanged");
    expect(h.commit).toHaveBeenCalledTimes(1);
  });

  it("出队使用已发布进度，普通进度不使管理预期版本失效；请求入队后保持原值", async () => {
    const h = setup(), entered = deferred<void>(), durable = deferred<CommitResult>();
    h.commit.mockImplementationOnce(async () => { entered.resolve(); return durable.promise; });
    const first = h.runner.execute(advance());
    await entered.promise;
    const pause = { kind: TaskCommitOperation.Pause as const, expected_task_version: 1, pause_id: fixtureId(501) };
    const input = { operation: pause, commit_id: fixtureId(502), correlation: { task_id: fixtureId(203), operation_id: fixtureId(503) } };
    const second = h.runner.execute(input);
    pause.expected_task_version = 999;
    input.commit_id = fixtureId(999);
    durable.resolve({ status: WriteStatus.Durable, receipt: receipt() });
    expect((await first).status).toBe("published");
    expect((await second).status).toBe("published");
    expect(h.commit.mock.calls[1]?.[0]).toMatchObject({ event_type: "task_control_committed", commit_id: fixtureId(502),
      payload: { phase: null }, changes: [{ expected_version: 2 }] });
    expect(h.runner.status().task).toMatchObject({ version: 3, value: { status: "paused", task_version: 2, progress_seq: 1,
      progress: { deadline_at: "1970-01-01T00:00:01.029Z" } } });
  });

  it("暂停先提交时，到期 advance 不写日志；显式恢复后才完成", async () => {
    const h = setup();
    await h.runner.execute(advance());
    await h.runner.execute(request({ kind: TaskCommitOperation.Pause, expected_task_version: 1, pause_id: fixtureId(501) }, 2));
    const paused = h.runner.status().task;
    h.clock.now_ms = 5000;
    expect(await h.runner.execute(advance(3))).toEqual({ status: "unchanged", task: paused });
    expect(h.commit).toHaveBeenCalledTimes(2);
    await h.runner.execute(request({ kind: TaskCommitOperation.Resume, expected_task_version: 2 }, 4));
    expect(h.runner.status().task.value.status).toBe("running");
    await h.runner.execute(advance(5));
    expect(h.runner.status().task).toMatchObject({ version: 5, value: { status: "succeeded", task_version: 4, progress_seq: 2 } });
    expect(h.commit.mock.calls[3]?.[0].payload.action_result).toMatchObject({
      completed_at: "1970-01-01T00:00:05.000Z", progress: { action: "wait", completed: true },
    });
  });

  it("末条完成先提交时，迟到暂停不能改写终态", async () => {
    const h = setup();
    await h.runner.execute(advance());
    h.clock.now_ms = 1029;
    const entered = deferred<void>(), durable = deferred<CommitResult>();
    h.commit.mockImplementationOnce(async () => { entered.resolve(); return durable.promise; });
    const finishing = h.runner.execute(advance(2));
    await entered.promise;
    const late = h.runner.execute(request({ kind: TaskCommitOperation.Pause, expected_task_version: 1, pause_id: fixtureId(501) }, 3));
    durable.resolve({ status: WriteStatus.Durable, receipt: receipt(2) });
    expect((await finishing).status).toBe("published");
    expect(await late).toEqual({ status: "rejected", code: "VERSION_CONFLICT" });
    expect(h.runner.status().task.value.status).toBe("succeeded");
    expect(h.commit).toHaveBeenCalledTimes(2);
  });

  it("存储明确拒绝不发布状态，后续合法提交仍能执行", async () => {
    const h = setup(), original = h.runner.status().task;
    h.commit.mockResolvedValueOnce({ status: WriteStatus.Rejected, code: WriteRejectionCode.VersionConflict, message: "测试冲突。" });
    expect(await h.runner.execute(advance())).toEqual({ status: "rejected", code: "version_conflict" });
    expect(h.runner.status()).toEqual({ task: original, pending: 0, blocked: false });
    expect((await h.runner.execute(advance(2))).status).toBe("published");
  });

  it("already_committed 仅接受对应提交的当前代次回执", async () => {
    const h = setup();
    h.commit.mockResolvedValueOnce({ status: WriteStatus.AlreadyCommitted, commit_id: advance().commit_id, receipt: receipt() });
    expect((await h.runner.execute(advance())).status).toBe("published");
  });

  it.each(["epoch", "closed"] as const)("提交期间前置检查 %s 变化使旧回执失效", async (change) => {
    const h = setup(), original = h.runner.status().task, entered = deferred<void>(), durable = deferred<CommitResult>();
    h.commit.mockImplementationOnce(async () => { entered.resolve(); return durable.promise; });
    const pending = h.runner.execute(advance());
    await entered.promise;
    if (change === "epoch") h.gate.storage_epoch = 2;
    else h.gate.writable = false;
    durable.resolve({ status: WriteStatus.Durable, receipt: receipt() });
    expect(await pending).toMatchObject({ status: "blocked", code: "STALE_STORAGE_EPOCH" });
    expect(h.runner.status()).toEqual({ task: original, pending: 0, blocked: true });
    h.gate.writable = true;
    expect((await h.runner.execute(advance(2))).status).toBe("blocked");
    expect(h.commit).toHaveBeenCalledTimes(1);
  });

  it.each(["throw", "fault", "wrong_id", "wrong_epoch"] as const)("提交结果 %s 保持旧状态并冻结后续请求", async (kind) => {
    const h = setup(), original = h.runner.status().task;
    const fault: StorageFault = { status: WriteStatus.StorageFault, phase: "sync", code: "test_sync_failed", write_outcome: WriteOutcome.Uncertain,
      attempted_event_id: fixtureId(301), last_durable_boundary: null, storage_epoch: 2 };
    if (kind === "throw") h.commit.mockRejectedValueOnce(new Error("Test commit failure."));
    else if (kind === "fault") h.commit.mockResolvedValueOnce(fault);
    else if (kind === "wrong_id") h.commit.mockResolvedValueOnce({ status: WriteStatus.AlreadyCommitted, commit_id: fixtureId(999), receipt: receipt() });
    else h.commit.mockResolvedValueOnce({ status: WriteStatus.Durable, receipt: { ...receipt(), storage_epoch: 2 } });
    const first = h.runner.execute(advance());
    const queued = h.runner.execute(request({ kind: TaskCommitOperation.Pause, expected_task_version: 1, pause_id: fixtureId(501) }, 2));
    expect((await first).status).toBe("blocked");
    expect((await queued).status).toBe("blocked");
    expect(h.runner.status()).toEqual({ task: original, pending: 0, blocked: true });
    expect((await h.runner.execute(advance(3))).status).toBe("blocked");
    expect(h.commit).toHaveBeenCalledTimes(1);
  });

  it("队列上限包含正在提交的请求", async () => {
    const h = setup(1), entered = deferred<void>(), durable = deferred<CommitResult>();
    h.commit.mockImplementationOnce(async () => { entered.resolve(); return durable.promise; });
    const pending = h.runner.execute(advance());
    await entered.promise;
    expect(await h.runner.execute(advance(2))).toEqual({ status: "rejected", code: "QUEUE_FULL" });
    durable.resolve({ status: WriteStatus.Durable, receipt: receipt() });
    await pending;
    expect(h.runner.status().pending).toBe(0);
    expect(h.commit).toHaveBeenCalledTimes(1);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])("拒绝非法队列上限 %s", (limit) => {
    expect(() => setup(limit)).toThrow("Invalid local task runner configuration.");
  });
});
