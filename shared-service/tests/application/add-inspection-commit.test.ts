import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { AddLifecycleOperation } from "../../../contracts/src/add-lifecycle-commit.js";
import { CleanStage, CleanStrategy } from "../../../contracts/src/action-subprogress.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { AddInspectionError, initialAddProgress } from "../../src/application/actions/add-inspection-context.js";
import { prepareAddInspectionCommit } from "../../src/application/tasks/add-inspection-commit.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { addInspectionIdentity, createAddInspectionInput, nonemptyInspection } from "../fixtures/add-inspection.js";
import { createActionContext } from "../fixtures/action-context.js";

describe("添加启动与检查候选", () => {
  it.each([false, true])("原子启动并选择前置清洗或来源（跳过=%s），隔离输入和原生关联", skip => {
    const input = createAddInspectionInput(skip), before = structuredClone(input), identity = addInspectionIdentity();
    const draft = prepareAddInspectionCommit(input, { ...identity, correlation: { ...identity.correlation, unit_id: randomUUID(), member_index: 0 } });
    const task = draft.changes[0].replacement;
    expect(draft.payload).toMatchObject({ operation: AddLifecycleOperation.Inspect, expected_device_version: input.device.version, parent_node_id: identity.parent_node_id });
    expect(draft.correlation).toEqual({ ...identity.correlation, task_id: input.task.entity_id, action_id: input.task.value.action_ids[0], operation_id: identity.operation_id });
    expect(task).toMatchObject({ version: 2, value: { status: TaskStatus.Running, task_version: 2, progress_seq: 1,
      started_at: new Date(input.now_ms).toISOString(), progress: { stage: skip ? AddStage.Source : AddStage.PreClean, node_index: 1, delivered_steps: "0", total_steps: "100" } } });
    expect(task.value.progress).toMatchObject({ clean_progress: skip ? null : { strategy: CleanStrategy.Pre, stage: CleanStage.Inspect, node_id: identity.clean_node_id } });
    expect(task.value.plan).toEqual(input.task.value.plan); expect(task.value.budgets).toEqual(input.task.value.budgets);
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress)).toBe(true);
  });
  it("运行中的后续添加保留开始时间、动作下标和原预算", () => {
    const base = createAddInspectionInput(true), action = base.task.value.plan.move_list[0]!, original = base.task.value;
    const input = { ...base, task: { ...base.task, value: { ...original, status: TaskStatus.Running, started_at: original.created_at, action_index: 1,
      plan: { ...original.plan, move_list: [{ action: ActionType.Wait, seconds: 1 } as const, action] }, action_ids: [randomUUID(), ...original.action_ids],
      budgets: original.budgets.map(budget => ({ ...budget, action_index: 1 })) } } };
    const task = prepareAddInspectionCommit(input, addInspectionIdentity()).changes[0].replacement;
    expect(task.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, started_at: original.created_at, progress: { action_index: 1, stage: AddStage.Source } });
    expect(task.value.budgets).toEqual(input.task.value.budgets);
  });
  it("已知非空保存普通暂停及原 Inspect，已有进度时保持 progress_seq", () => {
    const base = nonemptyInspection(), identity = addInspectionIdentity(), definition = ValidatedTaskDefinition.create(base.task);
    if (!definition) throw new Error("Fixed add required.");
    const input = { ...base, task: { ...base.task, value: { ...base.task.value, status: TaskStatus.Running, started_at: base.task.value.created_at,
      progress: initialAddProgress(definition, 0, identity.parent_node_id) } } };
    const task = prepareAddInspectionCommit(input, identity).changes[0].replacement;
    expect(task.value).toMatchObject({ status: TaskStatus.Paused, task_version: 2, progress_seq: 0, progress: input.task.value.progress,
      pause: { pause_id: identity.pause_id, reason: PauseReason.PreconditionFailed, locked: false, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] } });
  });
  it.each([false, true])("未知余量或未决影响只保存锁定暂停（余量未知=%s）", unknown => {
    const base = createAddInspectionInput(), contents = createActionContext().device.value.liquid_path.syringe_contents;
    if (contents.knowledge !== PhysicalKnowledge.Unknown) throw new Error("Unknown contents required.");
    const input: ActionContext = { ...base, device: { ...base.device, value: { ...base.device.value,
      ...(unknown ? { liquid_path: { ...base.device.value.liquid_path, knowledge: PhysicalKnowledge.Unknown, syringe_contents: contents } }
        : { unresolved_effects: [randomUUID()] }) } } };
    const task = prepareAddInspectionCommit(input, addInspectionIdentity()).changes[0].replacement;
    expect(task.value).toMatchObject({ status: TaskStatus.Paused, progress: { stage: AddStage.Inspect, node_index: 0 }, pause: { reason: PauseReason.DeviceUnknown,
      locked: true, required_items: [], reconciliation_id: null, allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] } });
    expect(task.value.budgets).toEqual(base.task.value.budgets);
  });
  it("非入口、预算占用、取消、旧时间及错误身份阻止构造", () => {
    const input = createAddInspectionInput(), identity = addInspectionIdentity(), original = input.task.value;
    for (const value of [{ ...original, status: TaskStatus.Interrupted }, { ...original, cancel_intent: true },
      { ...original, budgets: original.budgets.map(budget => ({ ...budget, reserved_steps: "1" })) },
      { ...original, budgets: original.budgets.map(budget => ({ ...budget, budget_nl: "1" })) }])
      expect(() => prepareAddInspectionCommit({ ...input, task: { ...input.task, value } }, identity)).toThrow(AddInspectionError);
    expect(() => prepareAddInspectionCommit({ ...input, now_ms: -1 }, identity)).toThrow(AddInspectionError);
    expect(() => prepareAddInspectionCommit(input, { ...identity, clean_node_id: identity.parent_node_id })).toThrow(AddInspectionError);
    const advanced = prepareAddInspectionCommit(input, identity).changes[0].replacement;
    expect(() => prepareAddInspectionCommit({ ...input, task: advanced }, identity)).toThrow(AddInspectionError);
  });
});
