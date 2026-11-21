import { describe, expect, it } from "vitest";
import { UvStage } from "../../../contracts/src/action-progress.js";
import type { UvProgress, WaitProgress } from "../../../contracts/src/action-progress.js";
import { CommunicationState, CounterSource, Effect, EvidenceBasis, MotionMode, ReferenceKind, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { PhysicalBasis } from "../../../contracts/src/inventory.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import type { ActionContext, SavedActionFact } from "../../src/application/actions/action-command.js";
import { UvAction } from "../../src/application/actions/uv-action.js";
import { UvActionContext, UvCompletionContext, UvInspectContext } from "../../src/application/actions/uv-context.js";
import { WaitAction } from "../../src/application/actions/wait-action.js";
import { ActionDecisionRegistry } from "../../src/application/actions/action-decision-registry.js";
import { LocalTaskContext, WaitAdvanceContext } from "../../src/application/tasks/actions/local-task-context.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createActionContext, fixtureId, waitAction, waitIdentity } from "../fixtures/action-context.js";

const identity = { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(202) };
const execution = { unit_id: fixtureId(301), operation_id: fixtureId(302), pause_id: fixtureId(303) };
const action = { action: ActionType.Uv, volume_ml: 0.00875 } as const;
function fixed(context: ActionContext): ValidatedTaskDefinition {
  const definition = ValidatedTaskDefinition.create(context.task);
  if (definition === undefined) throw new Error("测试任务必须通过固定边界。");
  return definition;
}
function known<T>(value: T) {
  return { knowledge: StateCertainty.Known as const, value, basis: PhysicalBasis.CommandDerived,
    evidence_ids: [fixtureId(205)], device_state_version: 4, candidate: null, unknown_reason: null };
}
function uvContext(): ActionContext {
  const base = createActionContext(), calibration = base.task.value.snapshot.calibrations.UV;
  return { ...base, execution_identity: execution,
    task: { ...base.task, value: { ...base.task.value, plan: { move_list: [action], initial_volumes_ml: {} },
      budgets: [{ action_id: identity.action_id, action_index: 0, budget_nl: "8750", used_steps: "0", reserved_steps: "0",
        calibration_id: calibration.calibration_id, calibration_version: calibration.version }] } },
    device: { ...base.device, value: { ...base.device.value, device_state_version: 4, comm_state: CommunicationState.Synced,
      communication_generation: fixtureId(304), armed: known(true), mode: MotionMode.Idle,
      resources: { ...base.device.value.resources, UV: { resource_version: 2, reference: known(ReferenceKind.Manual),
        position: known(0), board_position: known(0), counter_source: CounterSource.Command, stopped: known(true) } },
      capabilities: { ...base.device.value.capabilities, UV: known(true) } } },
  };
}
function inspect(context: ActionContext, definition: ValidatedTaskDefinition) {
  const progress = new UvAction().initialProgress(action, identity, context);
  return UvInspectContext.create(UvActionContext.create(action, progress, context, definition));
}
function terminal(): SavedActionFact {
  return { event_id: fixtureId(305), evidence_id: fixtureId(306), fact_key: `${execution.operation_id}/terminal`,
    operation_id: execution.operation_id, originating_service_instance_id: fixtureId(307),
    originating_communication_generation: fixtureId(304), observed_communication_generation: fixtureId(304),
    pico_request_id: 5, observed_at: "1970-01-01T00:00:01.000Z",
    observation: { kind: ObservationKind.Terminal, result: { operation: NativeOperation.PumpMove, result_code: TerminalCode.Ok,
      reason: "NONE", effect: Effect.Full, basis: EvidenceBasis.Software,
      payload: { resource_version: 4, requested_steps: 500, sent_steps: 500, board_delta: 500 } } } };
}

describe("受控执行上下文边界", () => {
  it("固定边界拒绝损坏计划和任务身份，动态边界拒绝固定数据漂移", () => {
    const context = createActionContext(), definition = fixed(context), broken = structuredClone(context.task);
    const first = broken.value.plan.move_list[0];
    if (first === undefined) throw new Error("缺少测试动作。");
    Reflect.set(first, "seconds", -1);
    expect(ValidatedTaskDefinition.create(broken)).toBeUndefined();
    expect(definition.current(broken)).toBeUndefined();
    expect(ValidatedTaskDefinition.create({ ...context.task, entity_id: fixtureId(999) })).toBeUndefined();
    expect(definition.current({ ...context.task, value: { ...context.task.value, task_version: 0 } })).toBeUndefined();
  });

  it("固定保证和本次上下文复制并冻结嵌套引用", () => {
    const context = structuredClone(createActionContext()), definition = fixed(context);
    const local = LocalTaskContext.create(context, { kind: TaskCommitOperation.Advance, node_id: identity.node_id }, definition);
    const first = context.task.value.plan.move_list[0];
    if (first === undefined) throw new Error("缺少测试动作。");
    Reflect.set(first, "seconds", 99);
    Reflect.set(context.task.value.snapshot.resource_profiles.UV, "speed_raw", 99);
    Reflect.set(context.task.value, "task_version", 99);
    expect(definition.plan.move_list[0]).toEqual(waitAction);
    expect(local.task.task_version).toBe(1);
    expect(local.input.task.value.snapshot.resource_profiles.UV.speed_raw).toBe(500);
    expect(Reflect.set(definition.plan.move_list, "0", action)).toBe(false);
    expect(Reflect.set(local.task, "task_version", 10)).toBe(false);
    expect(Reflect.set(local.input.task.value.snapshot.resource_profiles.UV, "speed_raw", 10)).toBe(false);
  });

  it("本地工厂拒绝损坏身份，等待工厂拒绝错误初始输出", () => {
    const context = createActionContext(), definition = fixed(context);
    expect(() => LocalTaskContext.create(context, { kind: TaskCommitOperation.Advance, node_id: "bad" }, definition))
      .toThrowError(expect.objectContaining({ code: "INVALID_OPERATION" }));
    const progress = new WaitAction().initialProgress(waitAction, waitIdentity, context);
    const damaged: ActionContext = { ...context, task: { ...context.task, value: { ...context.task.value,
      progress: { ...progress, action_id: fixtureId(999) } } } };
    expect(() => LocalTaskContext.create(damaged, { kind: TaskCommitOperation.Advance, node_id: identity.node_id }, definition))
      .toThrowError(expect.objectContaining({ code: "INVALID_TASK" }));
    class BrokenInitialWait extends WaitAction {
      override initialProgress(): WaitProgress { return { ...progress, node_id: fixtureId(999) }; }
    }
    const local = LocalTaskContext.create(context, { kind: TaskCommitOperation.Advance, node_id: identity.node_id }, definition);
    const registry = new ActionDecisionRegistry({ [ActionType.Wait]: new BrokenInitialWait(), [ActionType.Uv]: new UvAction() });
    expect(() => WaitAdvanceContext.create(local, registry, identity.node_id))
      .toThrowError(expect.objectContaining({ code: "INVALID_DECISION" }));
  });

  it("同一固定保证下重新检查任务、库存和设备，并隔离旧上下文", () => {
    const context = uvContext(), definition = fixed(context), first = inspect(context, definition);
    if (!(first instanceof UvInspectContext)) throw new Error("测试上下文必须可以运动。");
    Reflect.set(context.device.value.armed, "value", false);
    expect(first.motion.device.armed.value).toBe(true);
    expect(Reflect.set(first.motion, "delta", 1n)).toBe(false);
    const unavailable = inspect(context, definition);
    expect(unavailable).toMatchObject({ pause: { reason: PauseReason.DeviceNotReady } });
    const depleted: ActionContext = { ...context, inventories: context.inventories.map((entry) => entry.value.source_id === definition.snapshot.bindings.uv_pump
      ? { ...entry, value: { ...entry.value, reserved: { numerator: "100000000", denominator: "1" } } } : entry) };
    expect(inspect(depleted, definition)).toMatchObject({ pause: { reason: PauseReason.SourceUnavailable } });
    const cancelled: ActionContext = { ...context, task: { ...context.task, value: { ...context.task.value, cancel_intent: true } } };
    expect(() => inspect(cancelled, definition)).toThrowError(expect.objectContaining({ code: "INVALID_PROGRESS" }));
  });

  it("完成工厂拒绝缺失和错误事实，并只建立完成阶段的前提", () => {
    const context = uvContext(), definition = fixed(context), initial = new UvAction().initialProgress(action, identity, context);
    const progress: UvProgress = { ...initial, stage: UvStage.Pump, completed: false, node_index: 1, confirmed_steps: "500" };
    const unarmed: ActionContext = { ...context, device: { ...context.device, value: { ...context.device.value,
      armed: known(false), mode: MotionMode.Unarmed } } };
    expect(() => UvCompletionContext.create(UvActionContext.create(action, progress, unarmed, definition)))
      .toThrowError(expect.objectContaining({ code: "INVALID_FACT" }));
    const fact = terminal(), completed = UvCompletionContext.create(UvActionContext.create(action, progress, { ...unarmed, facts: [fact] }, definition));
    expect(completed).toBeInstanceOf(UvCompletionContext);
    if (fact.observation.kind !== ObservationKind.Terminal || fact.observation.result.operation !== NativeOperation.PumpMove
      || fact.observation.result.result_code !== TerminalCode.Ok) throw new Error("测试事实必须是成功泵运动。");
    Reflect.set(fact.observation.result.payload, "sent_steps", 499);
    expect(() => UvCompletionContext.create(UvActionContext.create(action, progress, { ...unarmed, facts: [fact] }, definition)))
      .toThrowError(expect.objectContaining({ code: "INVALID_FACT" }));
    if (!(completed instanceof UvCompletionContext)) throw new Error("缺少完成上下文。");
    expect(completed.fact.observation.result).toMatchObject({ payload: { sent_steps: 500 } });
  });
});
