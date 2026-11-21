import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import { nextPreCleanPosition } from "../../src/application/actions/clean-position.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { CleanPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { preCleanPositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { WaterPositionExecutionStatus as Status, WaterPositionExecutionCode as Code } from "../../src/application/tasks/primitives/water-position-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createCleanDoneContext as fixture, cleanDoneRuntime as runtime } from "../fixtures/clean-done.js";
import { createCleanLiftAfterContext } from "../fixtures/clean-lift-after.js";
import { replayCleanPump as replay } from "../fixtures/clean-pump-runtime.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof runtime>>;
function request(env: Runtime) {
  const { task_id, expected_task_version, identity } = env.request();
  return { task_id, expected_task_version, identity, operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} };
}
function parent(input: ReturnType<typeof fixture>) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required."); return progress;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

describe("前置清洗完成后推进父添加", () => {
  it.each([false, true])("清洗完成后原子交接任务并清除液路失效标记，独立来源 %s 的完整依据保留", independent => {
    const input = fixture(independent), before = structuredClone(input), progress = parent(input), decision = nextPreCleanPosition(input);
    expect(decision).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { stage: AddStage.Source, completed: false,
      node_id: progress.node_id, node_index: progress.node_index + 1, pending_unit_id: null, clean_progress: null, transfer_progress: null,
      dependency_versions: progress.dependency_versions, delivered_steps: "0", batch_steps: "0", batch_index: 0 } });
    const draft = preCleanPositionPolicy.prepareAdvance(input, fixtureId(5901), { operation_id: fixtureId(5902) });
    expect(draft.changes).toHaveLength(2); expect(draft.changes[1]?.replacement.value.liquid_path).toMatchObject({ invalidated_by: null, last_source: null, skip_basis: null }); expect(draft.input_event_ids).toEqual([]); expect(draft.settlement_keys).toEqual([]);
    expect(draft.payload.expected_device_version).toBe(input.device.version);
    expect(draft.changes[0].replacement).toMatchObject({ version: input.task.version + 1, value: { task_version: input.task.value.task_version + 1,
      progress_seq: input.task.value.progress_seq + 1, status: TaskStatus.Running, action_index: 0, inflight_unit: null, budgets: input.task.value.budgets } });
    expect(draft.changes[0].replacement.value.progress?.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
    expect(Object.isFrozen(draft.changes[0].replacement)).toBe(true); expect(input).toEqual(before);
  });
  it("未完成抬针、非安全高度、未停止及旧依赖均不推进", () => {
    expect(() => preCleanPositionPolicy.prepareAdvance(createCleanLiftAfterContext(), fixtureId(5901), { operation_id: fixtureId(5902) }))
      .toThrowError(expect.objectContaining({ code: WaterPositionErrorCode.PreconditionFailed }));
    const edits = [(input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.Z.position, "value", 1),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.Z.stopped, "value", false),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.WATER.stopped, "value", false),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.WATER, "resource_version", 999),
      (input: ReturnType<typeof fixture>) => Reflect.set(parent(input).dependency_versions, "sources", [])];
    for (const edit of edits) { const input = structuredClone(fixture()); edit(input); expect(nextPreCleanPosition(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed }); }
  });
  it("Z 或两泵的停止依据未知时保持锁定", () => {
    for (const resource of [DeviceResource.Z, DeviceResource.Syringe, DeviceResource.Water] as const) {
      const input = structuredClone(fixture()); Reflect.set(input.device.value.resources[resource], "stopped", createActionContext().device.value.resources[resource].stopped);
      expect(nextPreCleanPosition(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    }
  });
  it("独立模拟清洗链交接至 Source，同步前旧任务可见，重放及同内容重试保持结果", async () => {
    const env = await runtime(), input = request(env), now_ms = env.options.now(), actor = new CleanPositionExecutor({ ...env.options, now: () => now_ms });
    const submit = vi.spyOn(env.port, "submit"), entered = gate(), released = gate();
    try {
      const before = env.current(), inventories = env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id));
      const draft = preCleanPositionPolicy.prepareAdvance({ ...before, now_ms }, input.commit_id, { operation_id: input.operation_id });
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = actor.advance(input);
      try {
        await Promise.race([entered.promise, pending.then(() => { throw new Error("Advance did not reach synchronization."); })]);
        expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(submit).not.toHaveBeenCalled();
        expect(await actor.advance(input)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      } finally { released.release(); }
      const first = await pending; expect(first.status).toBe(Status.Succeeded);
      const after = env.current(); expect(after.task).toEqual(draft.changes[0].replacement); expect(after.device).toEqual(draft.changes[1]?.replacement);
      expect(after.task.value.progress).toMatchObject({ stage: AddStage.Source, completed: false, clean_progress: null, transfer_progress: null });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(submit).not.toHaveBeenCalled();
      expect(env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id))).toEqual(inventories);
      if (first.status !== Status.Succeeded) throw new Error("Durable handoff required.");
      expect(await env.writer.commit(draft)).toMatchObject({ status: WriteStatus.AlreadyCommitted, receipt: first.receipt });
      expect(await actor.advance({ ...input, expected_task_version: after.task.value.task_version })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 30000);
  it("私存拒绝篡改目标阶段、来源依据及预算，旧 done 保持可见", async () => {
    const env = await runtime();
    try {
      const before = env.current(), input = request(env), candidate = preCleanPositionPolicy.prepareAdvance({ ...before, now_ms: env.options.now() }, input.commit_id, { operation_id: input.operation_id });
      const edits = [(draft: typeof candidate) => Reflect.set(draft.changes[0].replacement.value.progress!, "stage", AddStage.Target),
        (draft: typeof candidate) => Reflect.set(draft.changes[0].replacement.value.progress!.dependency_versions, "sources", []),
        (draft: typeof candidate) => Reflect.set(draft.changes[0].replacement.value.budgets[0]!, "used_steps", "1")];
      for (const edit of edits) {
        const draft = structuredClone(candidate), bytes = Buffer.from(env.files.bytes); edit(draft);
        expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect(env.files.bytes).toEqual(bytes); expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device);
      }
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("交接同步失败保留旧 done、设备和库存，并阻塞后续调用", async () => {
    const env = await runtime(), input = request(env), actor = new CleanPositionExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = env.current(), inventories = env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id));
      env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected clean handoff failure.", write_outcome: WriteOutcome.Uncertain };
      expect(await actor.advance(input)).toMatchObject({ status: Status.Blocked, code: Code.AdvanceNotDurable }); expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device);
      expect(env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id))).toEqual(inventories); expect(submit).not.toHaveBeenCalled();
      expect(await actor.advance(input)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 30000);
  it("正式恢复中断 done 任务并拒绝旧交接候选", async () => {
    const env = await runtime();
    try {
      const input = request(env), before = env.current(), candidate = preCleanPositionPolicy.prepareAdvance({ ...before, now_ms: env.options.now() }, input.commit_id, { operation_id: input.operation_id });
      const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: createSimulationJournalCodec(),
        initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(),
        segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      expect(writer.readTask(before.task.entity_id)?.value.status).toBe(TaskStatus.Interrupted);
      const interrupted = writer.readTask(before.task.entity_id), bytes = Buffer.from(files.bytes);
      expect((await writer.commit(candidate)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(interrupted); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 30000);
});
