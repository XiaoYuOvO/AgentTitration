import { ActionType } from "../../../contracts/src/plan.js";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { TaskStatus, PauseReason, TaskAllowedOperation } from "../../../contracts/src/task-state.js";
import { describe, expect, it } from "vitest";
import { createNonVisualDecisionValidator } from "../../../contracts/src/action-decision.js";
import { WaitProgressSchema } from "../../../contracts/src/action-progress.js";
import { SimulationInventoryEntitySchema } from "../../../contracts/src/inventory.js";
import { SimulationDeviceEntitySchema } from "../../../contracts/src/simulation-device.js";
import { SimulationTaskEntitySchema } from "../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { ActionCommand } from "../../src/application/actions/action-command.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { WaitAction } from "../../src/application/actions/wait-action.js";
import { createActionContext, fixtureId, waitAction, waitIdentity } from "../fixtures/action-context.js";

const command = new WaitAction();
const validate = createNonVisualDecisionValidator();
function freeze(value: object): void {
  for (const child of Object.values(value)) if (child !== null && typeof child === "object") freeze(child);
  Object.freeze(value);
}

describe("无状态 WaitAction", () => {
  it("完整上下文样例通过实体 Schema", () => {
    const context = createActionContext();
    expect(createValidator(SimulationTaskEntitySchema)(context.task).valid).toBe(true);
    expect(createValidator(SimulationDeviceEntitySchema)(context.device).valid).toBe(true);
    const validateInventory = createValidator(SimulationInventoryEntitySchema);
    for (const inventory of context.inventories) expect(validateInventory(inventory).valid).toBe(true);
    expect(context.facts).toEqual([]);
  });
  it("继承统一基类并使用固定身份与空依赖版本", () => {
    const base: ActionCommand<ActionType.Wait> = command;
    expect(base).toBeInstanceOf(ActionCommand);
    expect(base.action).toBe("wait");
    const progress = base.initialProgress(waitAction, waitIdentity, createActionContext());
    expect(progress).toEqual({ schema_version: 1, action: "wait", ...waitIdentity, node_index: 0,
      stage: "waiting", completed: false, deadline_at: null, pending_unit_id: null,
      dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null,
        valve_version: null, liquid_path_version: null, sources: [] } });
    expect(createValidator(WaitProgressSchema)(progress).valid).toBe(true);
    expect(command.initialProgress(waitAction, waitIdentity, createActionContext())).not.toBe(progress);
  });
  it.each([1029, 5000])("暂停上下文沿用截止点，在 %s ms 计算到期候选", (now_ms) => {
    const context = createActionContext();
    const progress = command.initialProgress(waitAction, waitIdentity, context);
    const first = command.next(waitAction, progress, context);
    if (first.kind !== ActionDecisionKind.Wait || first.next_progress.action !== ActionType.Wait) throw new Error("首次决策必须等待。");
    expect(first.deadline_at).toBe("1970-01-01T00:00:01.029Z");
    expect(validate(first).valid).toBe(true);
    const waiting = command.next(waitAction, first.next_progress, { ...context, now_ms: 1028 });
    expect(waiting).toEqual(first);
    expect(validate(waiting).valid).toBe(true);
    const paused: ActionContext = { ...context, now_ms, task: { ...context.task, version: 2, value: {
      ...context.task.value, status: TaskStatus.Paused, task_version: 2, progress_seq: 1, progress: first.next_progress,
      pause: { pause_id: fixtureId(206), action_id: waitIdentity.action_id, reason: PauseReason.ManualPause, locked: false,
        required_items: [], reconciliation_id: null, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] },
    } } };
    const pausedBefore = structuredClone(paused);
    const done = command.next(waitAction, first.next_progress, paused);
    if (done.kind !== ActionDecisionKind.Done) throw new Error("到期计算必须返回候选 done。");
    expect(paused.task.value.status).toBe("paused");
    expect(paused).toEqual(pausedBefore);
    expect(done.next_progress).toEqual({ ...first.next_progress, node_index: 1, stage: "done", completed: true });
    expect(done.result.progress).toEqual(done.next_progress);
    expect(done.result.completed_at).toBe(new Date(now_ms).toISOString());
    expect(validate(done).valid).toBe(true);
    expect(progress.deadline_at).toBeNull();
  });
  it("同一实例交错处理不同进度时保持各自身份和截止点", () => {
    const context = createActionContext();
    const first = command.initialProgress(waitAction, waitIdentity, context);
    const otherIdentity = { ...waitIdentity, action_id: fixtureId(207), node_id: fixtureId(208) };
    const otherContext = createActionContext(5000, otherIdentity.action_id);
    const other = command.initialProgress(waitAction, otherIdentity, otherContext);
    const expected = command.next(waitAction, first, context);
    const second = command.next(waitAction, other, otherContext);
    expect(second.next_progress).toMatchObject({ ...otherIdentity, deadline_at: "1970-01-01T00:00:05.029Z" });
    expect(validate(second).valid).toBe(true);
    expect(command.next(waitAction, first, context)).toEqual(expected);
    expect(first.deadline_at).toBeNull();
    expect(other.deadline_at).toBeNull();
  });
  it("递归冻结动作、身份、上下文和进度后仍保持输入不变", () => {
    const input = { action: { ...waitAction }, identity: { ...waitIdentity }, context: createActionContext() };
    const before = structuredClone(input);
    freeze(input);
    const progress = command.initialProgress(input.action, input.identity, input.context);
    const saved = structuredClone(progress);
    freeze(progress);
    expect(validate(command.next(input.action, progress, input.context)).valid).toBe(true);
    expect(input).toEqual(before);
    expect(progress).toEqual(saved);
  });
});
