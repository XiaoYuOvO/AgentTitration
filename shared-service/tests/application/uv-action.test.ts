import { MotionMode, ReferenceKind } from "../../../contracts/src/device-results.js";
import { PhysicalBasis } from "../../../contracts/src/inventory.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { CommunicationState, CounterSource, TerminalCode, Effect, EvidenceBasis } from "../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { describe, expect, it } from "vitest";
import { createNonVisualDecisionValidator } from "../../../contracts/src/action-decision.js";
import { UvProgressSchema } from "../../../contracts/src/action-progress.js";
import type { UvProgress } from "../../../contracts/src/action-progress.js";
import type { ActionOf } from "../../../contracts/src/plan.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ActionContext, ActionIdentity, SavedActionFact } from "../../src/application/actions/action-command.js";
import { UvAction, UvActionError } from "../../src/application/actions/uv-action.js";
import { validateUvActionDecision } from "../../src/application/actions/validated-uv-decision.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";

const action: ActionOf<ActionType.Uv> = { action: ActionType.Uv, volume_ml: 0.00875 };
const identity: ActionIdentity<ActionType.Uv> = { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(202) };
const execution = { unit_id: fixtureId(301), operation_id: fixtureId(302), pause_id: fixtureId(303) };
const generation = fixtureId(304), eventId = fixtureId(305);
const validate = createNonVisualDecisionValidator();
function known<T>(value: T, device_state_version = 4) {
  return { knowledge: PhysicalKnowledge.Known as const, value, basis: PhysicalBasis.CommandDerived as const,
    evidence_ids: [fixtureId(205)], device_state_version, candidate: null, unknown_reason: null };
}
function readyContext(): ActionContext {
  const base = createActionContext(1000, identity.action_id), calibration = base.task.value.snapshot.calibrations.UV;
  return { ...base, execution_identity: execution,
    task: { ...base.task, value: { ...base.task.value,
      plan: { move_list: [action], initial_volumes_ml: {} }, budgets: [{ action_id: identity.action_id, action_index: 0,
        budget_nl: "8750", used_steps: "0", reserved_steps: "0", calibration_id: calibration.calibration_id, calibration_version: calibration.version }],
    } },
    device: { ...base.device, value: { ...base.device.value, device_state_version: 4, protocol_state_version: 4,
      comm_state: CommunicationState.Synced, communication_generation: generation, armed: known(true), mode: MotionMode.Idle,
      resources: { ...base.device.value.resources, UV: { resource_version: 2, reference: known(ReferenceKind.Manual as const),
        position: known(0), board_position: known(0), counter_source: CounterSource.Command, stopped: known(true) } },
      capabilities: { ...base.device.value.capabilities, UV: known(true) },
    } },
  };
}
function terminalFact(): SavedActionFact {
  return { event_id: eventId, evidence_id: fixtureId(306), fact_key: `${execution.operation_id}/terminal`,
    operation_id: execution.operation_id, originating_service_instance_id: fixtureId(307),
    originating_communication_generation: generation, observed_communication_generation: generation,
    pico_request_id: 5, observed_at: "1970-01-01T00:00:01.500Z",
    observation: { kind: ObservationKind.Terminal, result: { operation: NativeOperation.PumpMove, result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.Full, basis: EvidenceBasis.Software,
      payload: { resource_version: 4, requested_steps: 500, sent_steps: 500, board_delta: 500 } } },
  };
}
function settledContext(context: ActionContext, progress: UvProgress, facts: readonly SavedActionFact[]): ActionContext {
  return { ...context, now_ms: 1500, facts,
    task: { ...context.task, version: 2, value: { ...context.task.value, progress, progress_seq: 1,
      budgets: context.task.value.budgets.map((budget) => ({ ...budget, used_steps: "500", reserved_steps: "0" })) } },
    inventories: context.inventories.map((inventory) => inventory.value.source_id === context.task.value.snapshot.bindings.uv_pump && inventory.value.knowledge === PhysicalKnowledge.Known
      ? { ...inventory, version: inventory.version + 1, value: { ...inventory.value,
        remaining: { numerator: "99991250", denominator: "1" } } } : inventory),
    device: { ...context.device, version: 2, value: { ...context.device.value, device_state_version: 6,
      resources: { ...context.device.value.resources, UV: { ...context.device.value.resources.UV,
        resource_version: 4, position: known(500, 6), board_position: known(500, 6), stopped: known(true, 6) } } } },
  };
}

describe("单段 UV 纯动作", () => {
  it("输出边界继续拒绝错误动作身份、运动量和阶段判别", () => {
    const context = readyContext(), command = new UvAction(), progress = command.initialProgress(action, identity, context);
    const output = command.next(action, progress, context);
    expect(validateUvActionDecision(progress, context, output)).toEqual(output);
    for (const [field, value] of [["action_id", fixtureId(999)], ["confirmed_steps", "499"], ["completed", true]] as const) {
      const damaged = structuredClone(output);
      Reflect.set(damaged.next_progress, field, value);
      expect(() => validateUvActionDecision(progress, context, damaged))
        .toThrowError(expect.objectContaining({ code: "INVALID_PROGRESS" }));
    }
  });
  it("500 步从 inspect 生成设备候选，统一结算后的 pump 用已刷盘事实完成", () => {
    const command = new UvAction(), context = readyContext(), before = structuredClone(context);
    const progress = command.initialProgress(action, identity, context);
    expect(createValidator(UvProgressSchema)(progress).valid).toBe(true);
    expect(progress).toMatchObject({ ...identity, stage: "inspect", completed: false, total_steps: "500", confirmed_steps: "0", node_index: 0 });
    const device = command.next(action, progress, context);
    if (device.kind !== ExecutionUnitKind.Device || device.next_progress.action !== ActionType.Uv) throw new Error("UV 应生成设备单元。");
    expect(validate(device).valid).toBe(true);
    expect(device).toMatchObject({ unit_id: execution.unit_id, operation_id: execution.operation_id, node_id: identity.node_id,
      plan_revision: 1, command: { operation: "PMOVE", params: { pump: "UV", delta_steps: 500, speed_raw: 500,
        pump_version: 2, valve_version: 0, timeout_ms: 60000 } },
      dependency_versions: { device_state_version: 4, resource_versions: { UV: 2 }, platform_version: null,
        valve_version: null, liquid_path_version: null, sources: [{ source_id: fixtureId(44), batch_id: null,
          source_version: 1, inventory_id: fixtureId(44), inventory_version: 1 }] },
      member_effects: [{ member_index: 0, origin: "task", kind: "transfer", source_id: fixtureId(44), batch_id: null,
        calibration_id: fixtureId(73), calibration_version: 1, requested_steps: "500",
        destination: { kind: "fixed", source_id: fixtureId(44) }, liquid_path_effect: "preserve" }],
    });
    expect(device.next_progress).toMatchObject({ stage: "pump", total_steps: "500", confirmed_steps: "500", node_index: 1,
      pending_unit_id: null, node_id: identity.node_id });
    expect(progress.confirmed_steps).toBe("0");
    expect(context).toEqual(before);
    const settled = settledContext(context, device.next_progress, [terminalFact()]), settledBefore = structuredClone(settled);
    const done = command.next(action, device.next_progress, settled);
    if (done.kind !== ActionDecisionKind.Done) throw new Error("已确认的 UV 应完成。");
    expect(validate(done).valid).toBe(true);
    expect(done.next_progress).toMatchObject({ stage: "done", completed: true, confirmed_steps: "500", node_index: 2, node_id: identity.node_id });
    expect(done.result).toEqual({ schema_version: 1, completed_at: "1970-01-01T00:00:01.500Z", progress: done.next_progress, evidence_ids: [eventId] });
    expect(settled).toEqual(settledBefore);
  });

  it("未 ARM 时暂停，pump 缺少已刷盘事实时不能完成", () => {
    const command = new UvAction(), context = readyContext(), progress = command.initialProgress(action, identity, context);
    const paused = command.next(action, progress, { ...context, device: { ...context.device,
      value: { ...context.device.value, armed: known(false), mode: MotionMode.Unarmed } } });
    expect(validate(paused).valid).toBe(true);
    expect(paused).toMatchObject({ kind: "pause", pause: { pause_id: execution.pause_id, action_id: identity.action_id,
      reason: "device_not_ready", locked: false, allowed_operations: ["resume", "cancel"] } });
    const device = command.next(action, progress, context);
    if (device.kind !== ExecutionUnitKind.Device || device.next_progress.action !== ActionType.Uv) throw new Error("UV 应生成设备单元。");
    const pump = device.next_progress;
    expect(() => command.next(action, pump, settledContext(context, pump, [])))
      .toThrowError(expect.objectContaining({ name: UvActionError.name, code: "INVALID_FACT" }));
  });
});
