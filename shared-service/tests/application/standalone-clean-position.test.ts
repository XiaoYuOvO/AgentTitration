import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { CleanStage, CleanStrategy } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { PhysicalKnowledge, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../contracts/src/simulation-device.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { StandaloneCleanError } from "../../src/application/actions/standalone-clean-context.js";
import { nextStandaloneCleanPosition, StandaloneCleanPositionContext } from "../../src/application/actions/standalone-clean-position.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createPositionUnit } from "../../src/application/tasks/position-transition-support.js";
import { waterPositionExecution } from "../fixtures/water-position.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createStandaloneCleanPositionContext as fixture } from "../fixtures/standalone-clean-position.js";

function withDevice(input: ActionContext, device: SimulationDeviceEntity): ActionContext {
  const progress = input.task.value.progress; if (progress?.action !== ActionType.Clean) throw new Error("Clean required.");
  return { ...input, device, task: { ...input.task, value: { ...input.task.value, progress: { ...progress, dependency_versions: intakeDependencyVersions(device, []) } } } };
}
describe("独立清洗初始定位", () => {
  it("检查保留独立父身份和循环次数，生成冻结的抬针候选", () => {
    const input = fixture(), before = structuredClone(input), result = nextStandaloneCleanPosition(input);
    expect(result).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: {
      action: ActionType.Clean, action_id: fixtureId(201), node_id: fixtureId(331), node_index: 1, strategy: CleanStrategy.Standalone,
      stage: CleanStage.Lift, cycle_count: 2, cycle_index: 0, waste_id: fixtureId(330) } });
    expect(result).not.toHaveProperty("command"); expect(input).toEqual(before); expect(Object.isFrozen(result.next_progress)).toBe(true);
  });
  it.each([
    { stage: CleanStage.Lift, next: CleanStage.Waste, command: { operation: NativeOperation.MoveZ, params: { dz: -100, z_version: 2 } } },
    { stage: CleanStage.Waste, next: CleanStage.Lower, command: { operation: NativeOperation.MoveXy, params: { dx: -36263, dy: -984, platform_version: 4 } } },
    { stage: CleanStage.Lower, next: CleanStage.IntakeValve, command: { operation: NativeOperation.MoveZ, params: { dz: 104550, z_version: 2 } } },
  ])("$stage 使用独立废液位及深度", ({ stage, next, command }) => {
    const input = fixture(stage), before = structuredClone(input), result = nextStandaloneCleanPosition(input);
    expect(result).toMatchObject({ kind: ExecutionUnitKind.Device, command, next_progress: { stage: next, node_id: fixtureId(331), node_index: 1,
      cycle_index: 0, cycle_count: 2 }, dependency_versions: { valve_version: 2, liquid_path_version: 7 } });
    expect(input).toEqual(before); expect(Object.isFrozen(result)).toBe(true);
  });
  it("零步只有停止已确认时推进，否则保留 MZ0", () => {
    const input = fixture(CleanStage.Lift), z = input.device.value.resources.Z;
    if (z.position.knowledge !== PhysicalKnowledge.Known) throw new Error("Known Z required.");
    const device = { ...input.device, value: { ...input.device.value, resources: { ...input.device.value.resources,
      Z: { ...z, position: { ...z.position, value: 0 } } } } };
    expect(nextStandaloneCleanPosition(withDevice(input, device))).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { stage: CleanStage.Waste } });
    const unknown = { ...device, value: { ...device.value, resources: { ...device.value.resources,
      Z: { ...device.value.resources.Z, stopped: createActionContext().device.value.resources.Z.stopped } } } };
    expect(nextStandaloneCleanPosition(withDevice(input, unknown))).toMatchObject({ kind: ExecutionUnitKind.Device,
      command: { operation: NativeOperation.MoveZ, params: { dz: 0 } } });
    const missing = { ...unknown, value: { ...unknown.value, resources: { ...unknown.value.resources,
      Z: { ...unknown.value.resources.Z, resource_version: null } } } };
    expect(nextStandaloneCleanPosition(withDevice(input, missing))).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady });
  });
  it.each([CleanStage.Inspect, CleanStage.Lift, CleanStage.Waste, CleanStage.Lower])("%s 前精确非空余液和保存依赖失配时暂停", stage => {
    const input = fixture(stage), path = input.device.value.liquid_path;
    if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known path required.");
    const nonempty = withDevice(input, { ...input.device, value: { ...input.device.value, liquid_path: { ...path,
      syringe_contents: { ...path.syringe_contents, value: { ...path.syringe_contents.value, volume_nl: { numerator: "1", denominator: "1000" } } } } } });
    const result = nextStandaloneCleanPosition(nonempty);
    expect(result).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false, next_progress: nonempty.task.value.progress });
    expect(result).not.toHaveProperty("command");
    const value = input.device.value, pump = value.resources.SYRINGE;
    const devices: SimulationDeviceEntity[] = [
      { ...input.device, value: { ...value, liquid_path: { ...path, version: path.version + 1 } } },
      { ...input.device, value: { ...value, liquid_path: { ...path, valve: { ...path.valve, valve_version: 3 } } } },
      { ...input.device, value: { ...value, resources: { ...value.resources, SYRINGE: { ...pump, resource_version: (pump.resource_version ?? 0) + 1 } } } },
    ];
    for (const device of devices) {
      const changed = nextStandaloneCleanPosition({ ...input, device });
      expect(changed).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false, next_progress: input.task.value.progress });
      expect(changed).not.toHaveProperty("command");
    }
  });
  it.each([CleanStage.Inspect, CleanStage.Lift, CleanStage.Waste, CleanStage.Lower])("%s 前未知余量和设备未决影响保持锁定", stage => {
    const input = fixture(stage), path = input.device.value.liquid_path;
    const unknown: SimulationDeviceEntity = { ...input.device, value: { ...input.device.value, liquid_path: { ...path, knowledge: PhysicalKnowledge.Unknown,
      syringe_contents: { knowledge: PhysicalKnowledge.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: 1,
        unknown_reason: PhysicalUnknownReason.RecoveryRequired, candidate: null } } } };
    for (const device of [unknown, { ...input.device, value: { ...input.device.value, unresolved_effects: [fixtureId(340)] } }]) {
      const result = nextStandaloneCleanPosition(withDevice(input, device));
      expect(result).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true, next_progress: input.task.value.progress });
      expect(result).not.toHaveProperty("command");
    }
  });
  it("缺少独立废液位时暂停，错误父身份、策略及循环拒绝", () => {
    const input = fixture(), snapshot = input.task.value.snapshot, progress = input.task.value.progress;
    if (progress?.action !== ActionType.Clean) throw new Error("Clean required.");
    expect(nextStandaloneCleanPosition({ ...input, task: { ...input.task, value: { ...input.task.value,
      snapshot: { ...snapshot, layout: { ...snapshot.layout, waste_positions: [] } } } } }))
      .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed });
    for (const replacement of [{ ...progress, strategy: CleanStrategy.Pre }, { ...progress, cycle_count: 1 },
      { ...progress, action_id: fixtureId(349) }, { ...progress, cycle_index: 1 }]) {
      expect(() => nextStandaloneCleanPosition({ ...input, task: { ...input.task, value: { ...input.task.value, progress: replacement } } })).toThrow(StandaloneCleanError);
    }
    expect(() => nextStandaloneCleanPosition(fixture(CleanStage.IntakeValve))).toThrow(StandaloneCleanError);
  });
  it("取消、暂停、非运行和两级在途状态拒绝再次生成运动", () => {
    const input = fixture(CleanStage.Lift), value = input.task.value, progress = value.progress;
    if (progress?.action !== ActionType.Clean) throw new Error("Clean required.");
    const decision = nextStandaloneCleanPosition(input);
    if (decision.kind !== ExecutionUnitKind.Device) throw new Error("Motion required.");
    const unit = createPositionUnit(input.task, decision.next_progress, progress.node_id, decision.command, decision.dependency_versions, waterPositionExecution);
    const variants: ActionContext["task"]["value"][] = [
      { ...value, status: TaskStatus.Interrupted }, { ...value, cancel_intent: true },
      { ...value, pause: { pause_id: fixtureId(360), action_id: progress.action_id, locked: false, reason: PauseReason.ManualPause,
        required_items: [], reconciliation_id: null, allowed_operations: [] } },
      { ...value, inflight_unit: unit }, { ...value, progress: { ...progress, pending_unit_id: unit.unit_id } },
    ];
    for (const changed of variants) {
      const task = { ...input.task, value: changed };
      expect(ValidatedTaskDefinition.create(task)).toBeDefined();
      expect(() => nextStandaloneCleanPosition({ ...input, task })).toThrow(StandaloneCleanError);
    }
  });
  it("固定任务失配时拒绝，上下文隔离调用方修改", () => {
    const input = fixture(), fixed = ValidatedTaskDefinition.create(input.task);
    expect(fixed).toBeDefined();
    const changed: ActionContext = { ...input, task: { ...input.task, value: { ...input.task.value,
      plan: { ...input.task.value.plan, move_list: [{ action: ActionType.Clean, cycles: 3 }] } } } };
    expect(() => nextStandaloneCleanPosition(changed, fixed)).toThrow(StandaloneCleanError);
    const context = StandaloneCleanPositionContext.create(input, fixed);
    Reflect.set(input.device.value, "unresolved_effects", [fixtureId(350)]);
    expect(context.device.value.unresolved_effects).toEqual([]); expect(Object.isFrozen(context.progress)).toBe(true);
  });
});
