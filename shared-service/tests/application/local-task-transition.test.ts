import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PauseReason, TaskAllowedOperation, TaskStatus, TaskRequirementKind } from "../../../contracts/src/task-state.js";
import { LocalTaskTransitionErrorCode } from "../../src/application/tasks/actions/local-task-context.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { MemberOrigin, MemberEffectKind, EffectDestinationKind, LiquidPathEffect } from "../../../contracts/src/journal-schema.js";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { describe, expect, it } from "vitest";
import { ActionResultSchema } from "../../../contracts/src/action-decision.js";
import type { WaitProgress } from "../../../contracts/src/action-progress.js";
import type { SimulationTask, SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import { SimulationTaskEntitySchema } from "../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { ActionDecisionRegistry } from "../../src/application/actions/action-decision-registry.js";
import { UvAction } from "../../src/application/actions/uv-action.js";
import { WaitAction } from "../../src/application/actions/wait-action.js";
import { LocalTaskTransitionError, transitionLocalTask } from "../../src/application/tasks/actions/local-task-transition.js";
import type { LocalTaskOperation, LocalTaskTransition } from "../../src/application/tasks/actions/local-task-transition.js";
import { createActionContext, fixtureId, waitAction, waitIdentity } from "../fixtures/action-context.js";

const advance = { kind: TaskCommitOperation.Advance, node_id: waitIdentity.node_id } as const;
const pause = (expected_task_version: number): LocalTaskOperation => ({ kind: TaskCommitOperation.Pause, expected_task_version, pause_id: fixtureId(301) });
const validateTask = createValidator(SimulationTaskEntitySchema);
const validateResult = createValidator(ActionResultSchema);
function registry(): ActionDecisionRegistry {
  return new ActionDecisionRegistry();
}
function contextWith(value: Partial<SimulationTask> = {}, now_ms = 1000, version = 1): ActionContext {
  const context = createActionContext(now_ms);
  return { ...context, task: { ...context.task, version, value: { ...context.task.value, ...value } } };
}
function adopt(context: ActionContext, result: LocalTaskTransition, now_ms = context.now_ms): ActionContext {
  return { ...context, task: result.task, now_ms };
}
function step(context: ActionContext, operation: LocalTaskOperation, actions = registry()): LocalTaskTransition {
  const result = transitionLocalTask(context, operation, actions);
  if (result === null) throw new Error("预期非空任务候选。");
  expect(validateTask(result.task).valid).toBe(true);
  if (result.action_result !== null) expect(validateResult(result.action_result).valid).toBe(true);
  return result;
}
function initial(): WaitProgress {
  return new WaitAction().initialProgress(waitAction, waitIdentity, createActionContext());
}
function waiting(entity: SimulationTaskEntity): WaitProgress {
  const progress = entity.value.progress;
  if (progress === null || progress.action !== ActionType.Wait) throw new Error("缺少等待进度。");
  return progress;
}
function expectCode(context: ActionContext, operation: LocalTaskOperation, code: LocalTaskTransitionErrorCode, actions = registry()): void {
  expect(() => transitionLocalTask(context, operation, actions)).toThrowError(expect.objectContaining({ name: "LocalTaskTransitionError", code }));
}
function freeze(value: object): void {
  for (const child of Object.values(value)) if (child !== null && typeof child === "object") freeze(child);
  Object.freeze(value);
}
const manualPause: NonNullable<SimulationTask["pause"]> = {
  pause_id: fixtureId(301), action_id: waitIdentity.action_id, reason: PauseReason.ManualPause, locked: false,
  required_items: [], reconciliation_id: null, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel],
};

describe("本地等待任务转换候选", () => {
  it("开始执行只增加管理与存储版本，下一次推进才初始化等待", () => {
    const context = contextWith({ status: TaskStatus.Accepted, started_at: null });
    const start = step(context, advance);
    expect(start.event_type).toBe("task_control_committed");
    expect(start.action_result).toBeNull();
    expect(start.task.version).toBe(2);
    expect(start.task.value).toMatchObject({ status: "running", task_version: 2, progress_seq: 0,
      started_at: "1970-01-01T00:00:01.000Z", updated_at: "1970-01-01T00:00:01.000Z", progress: null });
    const first = step(adopt(context, start), advance);
    expect(first.event_type).toBe("effect_committed");
    expect(first.task.version).toBe(3);
    expect(first.task.value).toMatchObject({ task_version: 2, progress_seq: 1, action_index: 0,
      progress: { ...waitIdentity, deadline_at: "1970-01-01T00:00:01.029Z", node_index: 0, completed: false } });
    const unchanged = adopt(context, first, 1028);
    expect(transitionLocalTask(unchanged, advance, registry())).toBeNull();
    expect(context.task.value.status).toBe("accepted");
  });

  it("暂停到期保持原任务，显式恢复后再推进为成功候选", () => {
    const original = contextWith();
    const first = step(original, advance);
    const paused = step(adopt(original, first, 1010), pause(1));
    expect(paused.task.version).toBe(3);
    expect(paused.task.value).toMatchObject({ status: "paused", task_version: 2, progress_seq: 1, pause: manualPause });
    const expired = adopt(original, paused, 5000), snapshot = structuredClone(expired);
    freeze(expired);
    expect(transitionLocalTask(expired, advance, registry())).toBeNull();
    expect(expired).toEqual(snapshot);
    const resume = step(expired, { kind: TaskCommitOperation.Resume, expected_task_version: 2 });
    expect(resume.event_type).toBe("task_control_committed");
    expect(resume.task.value).toMatchObject({ status: "running", task_version: 3, progress_seq: 1, pause: null });
    expect(resume.task.value.progress).toEqual(first.task.value.progress);
    const resumed = adopt(expired, resume), before = structuredClone(resumed);
    const done = step(resumed, advance);
    expect(done.event_type).toBe("task_control_committed");
    expect(done.task.version).toBe(5);
    expect(done.task.value).toMatchObject({ status: "succeeded", task_version: 4, progress_seq: 2,
      finished_at: "1970-01-01T00:00:05.000Z", progress: { stage: "done", completed: true, node_index: 1 } });
    expect(done.action_result?.progress).toEqual(done.task.value.progress);
    expect(resumed).toEqual(before);
    expectCode(adopt(resumed, done), pause(4), LocalTaskTransitionErrorCode.InvalidState);
  });

  it("多等待串联保留前一动作完成结果，跨动作仅增加进度版本", () => {
    const base = createActionContext();
    const context = contextWith({ plan: { ...base.task.value.plan, move_list: [waitAction, waitAction] },
      action_ids: [waitIdentity.action_id, fixtureId(302)] });
    const first = step(context, advance);
    const middle = step(adopt(context, first, 1029), advance);
    expect(middle.event_type).toBe("effect_committed");
    expect(middle.task.value).toMatchObject({ status: "running", task_version: 1, progress_seq: 2, action_index: 1, progress: null });
    expect(middle.action_result?.progress).toMatchObject({ action_id: waitIdentity.action_id, action_index: 0, completed: true });
    const secondAdvance = { kind: TaskCommitOperation.Advance, node_id: fixtureId(303) } as const;
    const second = step(adopt(context, middle, 1029), secondAdvance);
    expect(waiting(second.task)).toMatchObject({ action_id: fixtureId(302), action_index: 1,
      node_id: fixtureId(303), deadline_at: "1970-01-01T00:00:01.058Z" });
    const done = step(adopt(context, second, 1058), secondAdvance);
    expect(done.task.version).toBe(5);
    expect(done.task.value).toMatchObject({ status: "succeeded", task_version: 2, progress_seq: 4, action_index: 1 });
    expect(done.action_result?.progress.action_id).toBe(fixtureId(302));
    expect(middle.action_result?.progress.action_id).toBe(waitIdentity.action_id);
  });

  it.each([TaskStatus.Accepted, TaskStatus.Running, TaskStatus.Paused] as const)("从 %s 取消只改变管理和存储版本", (status) => {
    const context = contextWith({ status, started_at: status === TaskStatus.Accepted ? null : "1970-01-01T00:00:00.000Z",
      pause: status === TaskStatus.Paused ? manualPause : null });
    const result = step(context, { kind: TaskCommitOperation.Cancel, expected_task_version: 1 });
    expect(result.event_type).toBe("task_control_committed");
    expect(result.task.version).toBe(2);
    expect(result.task.value).toMatchObject({ status: "cancelled", task_version: 2, progress_seq: 0,
      cancel_intent: true, pause: null, finished_at: "1970-01-01T00:00:01.000Z" });
    expect(result.action_result).toBeNull();
  });
  it("执行前暂停保留空开始时间，恢复时首次记录开始时间", () => {
    const context = contextWith({ status: TaskStatus.Accepted, started_at: null });
    const paused = step(context, pause(1));
    expect(paused.task.value.started_at).toBeNull();
    const resumed = step(adopt(context, paused, 2000), { kind: TaskCommitOperation.Resume, expected_task_version: 2 });
    expect(resumed.task.value).toMatchObject({ status: "running", task_version: 3, progress_seq: 0,
      started_at: "1970-01-01T00:00:02.000Z", progress: null });
  });
  it("取消保留已保存的截止点和进度序号", () => {
    const context = contextWith(), first = step(context, advance);
    const cancelled = step(adopt(context, first, 1010), { kind: TaskCommitOperation.Cancel, expected_task_version: 1 });
    expect(cancelled.task.value.progress).toEqual(first.task.value.progress);
    expect(cancelled.task.value.progress_seq).toBe(1);
  });

  it("拒绝损坏结构、信封、动作数组与进度身份", () => {
    const context = contextWith();
    const extra = structuredClone(context); Reflect.set(extra.task, "unexpected", true);
    expectCode(extra, advance, LocalTaskTransitionErrorCode.InvalidTask);
    expectCode({ ...context, task: { ...context.task, entity_id: fixtureId(399) } }, advance, LocalTaskTransitionErrorCode.InvalidTask);
    expectCode(contextWith({ action_ids: [waitIdentity.action_id, fixtureId(302)] }), advance, LocalTaskTransitionErrorCode.InvalidTask);
    expectCode(contextWith({ action_index: 1 }), advance, LocalTaskTransitionErrorCode.InvalidTask);
    expectCode(contextWith({ action_ids: ["bad-id"] }), advance, LocalTaskTransitionErrorCode.InvalidTask);
    for (const progress of [{ ...initial(), action_id: fixtureId(399) }, { ...initial(), action_index: 1 },
      { ...initial(), node_id: "bad-id" }]) expectCode(contextWith({ progress }), advance, LocalTaskTransitionErrorCode.InvalidTask);
    expectCode(contextWith({ status: TaskStatus.Paused, pause: { ...manualPause, action_id: fixtureId(399) } }), pause(1), LocalTaskTransitionErrorCode.InvalidTask);
  });
  it("非等待动作返回稳定错误", () => {
    expectCode(contextWith({ plan: { move_list: [{ action: ActionType.Uv, volume_ml: 1 }], initial_volumes_ml: {} } }), advance, LocalTaskTransitionErrorCode.UnsupportedAction);
    expect(new LocalTaskTransitionError(LocalTaskTransitionErrorCode.InvalidTask)).toBeInstanceOf(Error);
  });
  it("管理操作检查当前任务版本和操作身份", () => {
    for (const operation of [pause(2), { kind: TaskCommitOperation.Resume, expected_task_version: 2 },
      { kind: TaskCommitOperation.Cancel, expected_task_version: 2 }] satisfies LocalTaskOperation[]) expectCode(contextWith(), operation, LocalTaskTransitionErrorCode.VersionConflict);
    expectCode(contextWith(), { kind: TaskCommitOperation.Advance, node_id: "bad-id" }, LocalTaskTransitionErrorCode.InvalidOperation);
    expectCode(contextWith(), { kind: TaskCommitOperation.Pause, pause_id: "bad-id", expected_task_version: 1 }, LocalTaskTransitionErrorCode.InvalidOperation);
    for (const expected_task_version of [0, -1, 0.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expectCode(contextWith(), { kind: TaskCommitOperation.Cancel, expected_task_version }, LocalTaskTransitionErrorCode.InvalidOperation);
    }
    expectCode(contextWith(), { kind: TaskCommitOperation.Resume, expected_task_version: 1 }, LocalTaskTransitionErrorCode.InvalidState);
  });
  it("锁定、非手动暂停、处置项和操作许可不能被恢复绕过", () => {
    const locked = contextWith({ status: TaskStatus.Paused, pause: { ...manualPause, locked: true, allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] } });
    for (const kind of [TaskCommitOperation.Resume, TaskCommitOperation.Cancel] as const) expectCode(locked, { kind, expected_task_version: 1 }, LocalTaskTransitionErrorCode.InvalidState);
    const blocked: NonNullable<SimulationTask["pause"]>[] = [
      { ...manualPause, reason: PauseReason.DeviceFailure }, { ...manualPause, required_items: [{ kind: TaskRequirementKind.DeviceReady }] },
      { ...manualPause, allowed_operations: [TaskAllowedOperation.Cancel] }, { ...manualPause, reconciliation_id: fixtureId(399) },
    ];
    for (const pause of blocked) expectCode(contextWith({ status: TaskStatus.Paused, pause }), { kind: TaskCommitOperation.Resume, expected_task_version: 1 }, LocalTaskTransitionErrorCode.InvalidState);
    expectCode(contextWith({ cancel_intent: true }), advance, LocalTaskTransitionErrorCode.InvalidState);
    expectCode(contextWith({ progress: { ...initial(), pending_unit_id: fixtureId(399) } }), advance, LocalTaskTransitionErrorCode.InvalidState);
    const inflight: NonNullable<SimulationTask["inflight_unit"]> = {
      schema_version: 1, kind: ExecutionUnitKind.Device, unit_id: fixtureId(310), operation_id: fixtureId(311), node_id: waitIdentity.node_id,
      plan_revision: 1, dependency_versions: initial().dependency_versions, next_progress: initial(),
      command: { operation: NativeOperation.Ping, params: {} }, member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.None,
        source_id: null, batch_id: null, calibration_id: null, calibration_version: null, requested_steps: "0",
        destination: { kind: EffectDestinationKind.None }, liquid_path_effect: LiquidPathEffect.Preserve }],
    };
    for (const operation of [advance, pause(1), { kind: TaskCommitOperation.Cancel, expected_task_version: 1 }] satisfies LocalTaskOperation[]) {
      expectCode(contextWith({ inflight_unit: inflight }), operation, LocalTaskTransitionErrorCode.InvalidState);
    }
  });
  it.each([TaskStatus.Paused, TaskStatus.Pausing, TaskStatus.Cancelling, TaskStatus.Succeeded, TaskStatus.Cancelled, TaskStatus.Failed, TaskStatus.Interrupted] as const)("%s 不产生推进候选", (status) => {
    const base = contextWith(), first = step(base, advance), context = adopt(base, first, 2000);
    let inactive: ActionContext;
    if (status === TaskStatus.Succeeded) inactive = adopt(context, step(context, advance));
    else if (status === TaskStatus.Paused) inactive = adopt(context, step(context, pause(1)));
    else if (status === TaskStatus.Cancelled) inactive = adopt(context, step(context, { kind: TaskCommitOperation.Cancel, expected_task_version: 1 }));
    else inactive = { ...context, task: { ...context.task, version: 3, value: { ...context.task.value,
      status, task_version: 2, cancel_intent: status === TaskStatus.Cancelling, updated_at: "1970-01-01T00:00:02.000Z",
      finished_at: status === TaskStatus.Failed || status === TaskStatus.Interrupted ? "1970-01-01T00:00:02.000Z" : null,
    } } };
    const before = structuredClone(inactive);
    expect(transitionLocalTask(inactive, advance, registry())).toBeNull();
    expect(inactive).toEqual(before);
    for (const kind of [TaskCommitOperation.Pause, TaskCommitOperation.Resume, TaskCommitOperation.Cancel] as const) {
      if (status === TaskStatus.Paused || status === TaskStatus.Pausing || status === TaskStatus.Cancelling) continue;
      const operation = kind === TaskCommitOperation.Pause ? pause(2) : { kind, expected_task_version: 2 };
      expectCode(inactive, operation, LocalTaskTransitionErrorCode.InvalidState);
    }
  });

  it.each([NaN, Infinity, 0.5, -62_167_219_200_001, 253_402_300_800_000, -1])("拒绝无效或倒退当前时间 %s", (now_ms) => {
    expectCode(contextWith({}, now_ms), advance, LocalTaskTransitionErrorCode.InvalidTime);
  });
  it("校验历史时间顺序、截止点、四位年份及时间耗尽", () => {
    const second = "1970-01-01T00:00:01.000Z", before = "1969-12-31T23:59:59.000Z";
    expectCode(contextWith({ created_at: second }), advance, LocalTaskTransitionErrorCode.InvalidTime);
    expectCode(contextWith({ started_at: before }), advance, LocalTaskTransitionErrorCode.InvalidTime);
    expectCode(contextWith({ finished_at: before }), advance, LocalTaskTransitionErrorCode.InvalidTime);
    expectCode(contextWith({ progress: { ...initial(), deadline_at: "+010000-01-01T00:00:00.000Z" } }), advance, LocalTaskTransitionErrorCode.InvalidTask);
    expectCode(contextWith({ progress: { ...initial(), deadline_at: before } }), advance, LocalTaskTransitionErrorCode.InvalidTime);
    expectCode(contextWith({}, 253_402_300_799_999), advance, LocalTaskTransitionErrorCode.ResourceExhausted);
    expectCode(contextWith({ plan: { move_list: [{ action: ActionType.Wait, seconds: 0.0001 }], initial_volumes_ml: {} } }), advance, LocalTaskTransitionErrorCode.InvalidTask);
  });
  it("仅检查当前候选增加的版本，无变化时允许已耗尽计数", () => {
    const maximum = Number.MAX_SAFE_INTEGER;
    expectCode(contextWith({}, 1000, maximum), advance, LocalTaskTransitionErrorCode.ResourceExhausted);
    expectCode(contextWith({ progress_seq: maximum }), advance, LocalTaskTransitionErrorCode.ResourceExhausted);
    expectCode(contextWith({ task_version: maximum, status: TaskStatus.Accepted, started_at: null }), advance, LocalTaskTransitionErrorCode.ResourceExhausted);
    const first = step(contextWith({ task_version: maximum }), advance);
    expect(first.task.value.task_version).toBe(maximum);
    expectCode(adopt(contextWith(), first, 1029), advance, LocalTaskTransitionErrorCode.ResourceExhausted);
    const saved = { ...initial(), deadline_at: "1970-01-01T00:00:01.029Z", node_index: maximum };
    const unchanged = contextWith({ progress: saved, progress_seq: maximum, task_version: maximum }, 1000, maximum);
    expect(transitionLocalTask(unchanged, advance, registry())).toBeNull();
    expectCode({ ...unchanged, now_ms: 1029 }, advance, LocalTaskTransitionErrorCode.ResourceExhausted);
  });
  it("非零预算预留阻止候选，零预留完整保留，空推进仍返回 null", () => {
    const base = createActionContext(), calibration = base.task.value.snapshot.calibrations.UV;
    const budgets: SimulationTask["budgets"] = [{ action_id: fixtureId(302), action_index: 1, budget_nl: "1000000",
      used_steps: "2", reserved_steps: "1", calibration_id: calibration.calibration_id, calibration_version: calibration.version }];
    const context = contextWith({ plan: { move_list: [waitAction, { action: ActionType.Uv, volume_ml: 1 }], initial_volumes_ml: {} },
      action_ids: [waitIdentity.action_id, fixtureId(302)], budgets });
    const before = structuredClone(context);
    for (const operation of [advance, pause(1), { kind: TaskCommitOperation.Cancel, expected_task_version: 1 }] satisfies LocalTaskOperation[]) {
      expectCode(context, operation, LocalTaskTransitionErrorCode.InvalidState);
    }
    expectCode({ ...context, task: { ...context.task, value: { ...context.task.value, status: TaskStatus.Accepted, started_at: null } } }, advance, LocalTaskTransitionErrorCode.InvalidState);
    const paused: ActionContext = { ...context, task: { ...context.task, value: { ...context.task.value, status: TaskStatus.Paused, pause: manualPause } } };
    expect(transitionLocalTask(paused, advance, registry())).toBeNull();
    expectCode(paused, { kind: TaskCommitOperation.Resume, expected_task_version: 1 }, LocalTaskTransitionErrorCode.InvalidState);
    const saved: ActionContext = { ...context, task: { ...context.task, value: { ...context.task.value,
      progress: { ...initial(), deadline_at: "1970-01-01T00:00:01.029Z" },
    } } };
    expect(transitionLocalTask(saved, advance, registry())).toBeNull();
    expectCode({ ...saved, now_ms: 1029 }, advance, LocalTaskTransitionErrorCode.InvalidState);
    const zero: ActionContext = { ...context, task: { ...context.task, value: { ...context.task.value,
      budgets: budgets.map((budget) => ({ ...budget, reserved_steps: "0" })),
    } } };
    for (const operation of [advance, pause(1), { kind: TaskCommitOperation.Cancel, expected_task_version: 1 }] satisfies LocalTaskOperation[]) {
      expect(step(zero, operation).task.value.budgets).toEqual(zero.task.value.budgets);
    }
    expect(context).toEqual(before);
  });
  it("拒绝注册动作产生的错误决策和身份", () => {
    class WrongIdentity extends WaitAction {
      override next(...args: Parameters<WaitAction["next"]>): ReturnType<WaitAction["next"]> {
        const decision = super.next(...args);
        return decision.kind === ActionDecisionKind.Wait ? { ...decision, next_progress: { ...decision.next_progress, action_id: fixtureId(399) } } : decision;
      }
    }
    class WrongDeadline extends WaitAction {
      override next(...args: Parameters<WaitAction["next"]>): ReturnType<WaitAction["next"]> {
        const decision = super.next(...args);
        return decision.kind === ActionDecisionKind.Wait ? { ...decision, deadline_at: "bad-date" } : decision;
      }
    }
    for (const command of [new WrongIdentity(), new WrongDeadline()]) {
      const actions = new ActionDecisionRegistry({ [ActionType.Wait]: command, [ActionType.Uv]: new UvAction() });
      expectCode(contextWith(), advance, LocalTaskTransitionErrorCode.InvalidDecision, actions);
    }
  });
  it("冻结完整上下文和操作后仍能生成独立候选", () => {
    const context = contextWith(), operation = { ...advance }, before = structuredClone(context);
    freeze(context); freeze(operation);
    const first = step(context, operation);
    expect(context).toEqual(before);
    expect(operation).toEqual(advance);
    expect(first.task).not.toBe(context.task);
    expect(first.task.value.snapshot).not.toBe(context.task.value.snapshot);
    expect(step(context, operation)).toEqual(first);
  });
});
