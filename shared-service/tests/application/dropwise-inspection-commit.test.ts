import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { DropwiseLifecycleOperation } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { DropwiseInspectionError, initialDropwiseProgress } from "../../src/application/actions/dropwise-inspection-context.js";
import { prepareDropwiseInspectionCommit } from "../../src/application/tasks/transfer/dropwise-inspection-commit.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createDropwiseInspectionInput, dropwiseInspectionIdentity } from "../fixtures/dropwise-inspection.js";

describe("滴加启动与检查候选", () => {
  it.each([false, true])("Accepted原子启动，固定首份并选择来源或目标（复用=%s）", reuse => {
    const input = createDropwiseInspectionInput(reuse ? "75" : "0", "2"), before = structuredClone(input), identity = dropwiseInspectionIdentity();
    const draft = prepareDropwiseInspectionCommit(input, { ...identity, correlation: { ...identity.correlation, unit_id: randomUUID(), member_index: 0, communication_generation: randomUUID(), pico_request_id: 1 } }), task = draft.changes[0].replacement;
    expect(draft.payload).toMatchObject({ operation: DropwiseLifecycleOperation.Inspect, expected_device_version: input.device.version, parent_node_id: identity.parent_node_id });
    expect(draft.correlation).toEqual({ ...identity.correlation, task_id: input.task.entity_id, action_id: input.task.value.action_ids[0], operation_id: identity.operation_id });
    expect(task).toMatchObject({ version: 2, value: { status: TaskStatus.Running, task_version: 2, progress_seq: 1,
      started_at: new Date(input.now_ms).toISOString(), progress: { stage: reuse ? DropwiseStage.Target : DropwiseStage.Source, node_index: 1,
        total_steps: "23", delivered_steps: "0", portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", batch_index: 0 } } });
    expect(task.value.plan).toEqual(input.task.value.plan); expect(task.value.budgets).toEqual(input.task.value.budgets);
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress)).toBe(true);
  });
  it("Running的后续滴加保留开始时间、动作下标和原预算", () => {
    const base = createDropwiseInspectionInput(), action = base.task.value.plan.move_list[0]!, original = base.task.value;
    const input = { ...base, task: { ...base.task, value: { ...original, status: TaskStatus.Running, started_at: original.created_at, action_index: 1,
      plan: { ...original.plan, move_list: [{ action: ActionType.Wait, seconds: 1 } as const, action] }, action_ids: [randomUUID(), ...original.action_ids],
      budgets: original.budgets.map(budget => ({ ...budget, action_index: 1 })) } } };
    const task = prepareDropwiseInspectionCommit(input, dropwiseInspectionIdentity()).changes[0].replacement;
    expect(task.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, started_at: original.created_at, progress: { action_index: 1, stage: DropwiseStage.Source } });
    expect(task.value.budgets).toEqual(input.task.value.budgets);
  });
  it("异来源余液保存普通暂停及原Inspect，已有进度时保持progress_seq", () => {
    const base = createDropwiseInspectionInput("25", "1", fixtureId(42)), identity = dropwiseInspectionIdentity(), fixed = ValidatedTaskDefinition.create(base.task)!;
    const input = { ...base, task: { ...base.task, value: { ...base.task.value, status: TaskStatus.Running, started_at: base.task.value.created_at,
      progress: initialDropwiseProgress(fixed, 0, identity.parent_node_id) } } };
    const task = prepareDropwiseInspectionCommit(input, identity).changes[0].replacement;
    expect(task.value).toMatchObject({ status: TaskStatus.Paused, task_version: 2, progress_seq: 0, progress: input.task.value.progress,
      pause: { pause_id: identity.pause_id, reason: PauseReason.PreconditionFailed, locked: false, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] } });
  });
  it.each([false, true])("未知内容或未决影响保存锁定暂停（未知=%s）", unknown => {
    const base = createDropwiseInspectionInput(), path = createActionContext().device.value.liquid_path;
    const input = { ...base, device: { ...base.device, value: { ...base.device.value, ...(unknown ? { liquid_path: path } : { unresolved_effects: [randomUUID()] }) } } };
    const task = prepareDropwiseInspectionCommit(input, dropwiseInspectionIdentity()).changes[0].replacement;
    expect(task.value).toMatchObject({ status: TaskStatus.Paused, progress: { stage: DropwiseStage.Inspect, node_index: 0 }, pause: { reason: PauseReason.DeviceUnknown,
      locked: true, required_items: [], reconciliation_id: null, allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] } });
    expect(task.value.budgets).toEqual(base.task.value.budgets); expect(input.device.value.liquid_path.knowledge).toBe(unknown ? StateCertainty.Unknown : StateCertainty.Known);
  });
  it("非入口、预算占用、取消、旧时间及错误身份阻止构造", () => {
    const input = createDropwiseInspectionInput(), identity = dropwiseInspectionIdentity(), original = input.task.value;
    for (const value of [{ ...original, status: TaskStatus.Interrupted }, { ...original, cancel_intent: true },
      { ...original, budgets: original.budgets.map(budget => ({ ...budget, reserved_steps: "1" })) },
      { ...original, budgets: original.budgets.map(budget => ({ ...budget, budget_nl: "1" })) }])
      expect(() => prepareDropwiseInspectionCommit({ ...input, task: { ...input.task, value } }, identity)).toThrow(DropwiseInspectionError);
    expect(() => prepareDropwiseInspectionCommit({ ...input, now_ms: -1 }, identity)).toThrow(DropwiseInspectionError);
    expect(() => prepareDropwiseInspectionCommit(input, { ...identity, parent_node_id: "invalid" })).toThrow(DropwiseInspectionError);
    const advanced = prepareDropwiseInspectionCommit(input, identity).changes[0].replacement;
    expect(() => prepareDropwiseInspectionCommit({ ...input, task: advanced }, identity)).toThrow(DropwiseInspectionError);
  });
});
