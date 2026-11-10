import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { CleanStage, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { PhysicalKnowledge, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../contracts/src/simulation-device.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { initialAddProgress } from "../../src/application/actions/add-inspection-context.js";
import { AddInspectionDecisionKind, inspectAdd } from "../../src/application/actions/add-inspection.js";
import { CleanPositionContext, CleanPositionError, nextPreCleanPosition } from "../../src/application/actions/clean-position.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createWaterPositionContext } from "../fixtures/water-position.js";

function fixture(stage = CleanStage.Inspect): ActionContext {
  const base = createWaterPositionContext(stage === CleanStage.Waste || stage === CleanStage.Lower ? TransferStage.Move : TransferStage.Lift);
  const path = base.device.value.liquid_path; if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known path required.");
  const task: ActionContext["task"] = { ...base.task, value: { ...base.task.value, progress: null,
    plan: { move_list: [{ action: ActionType.Add, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.0025, target_tube: 0, post_clean_count: 2 }], initial_volumes_ml: { "0": 0 } },
    budgets: base.task.value.budgets.map(budget => ({ ...budget, reserved_steps: "0" })) } };
  const fixed = ValidatedTaskDefinition.create(task); if (!fixed) throw new Error("Fixed add required.");
  const input: ActionContext = { ...base, task: { ...task, value: { ...task.value, progress: initialAddProgress(fixed, 0, fixtureId(202)) } },
    device: { ...base.device, value: { ...base.device.value, liquid_path: { ...path, skip_basis: null, last_source: null, last_completed_action: null,
      syringe_contents: { ...path.syringe_contents, value: { volume_nl: { numerator: "0", denominator: "7" }, source_id: null, batch_id: null } } } } } };
  const inspected = inspectAdd(input, fixtureId(230)), parent = inspected.next_progress;
  if (inspected.kind !== AddInspectionDecisionKind.Advance || parent.completed || !parent.clean_progress) throw new Error("Pre-clean required.");
  return { ...input, task: { ...input.task, value: { ...input.task.value, progress: { ...parent, clean_progress: { ...parent.clean_progress, stage } } } } };
}
function withDevice(input: ActionContext, device: SimulationDeviceEntity): ActionContext {
  const parent = input.task.value.progress; if (parent?.action !== ActionType.Add) throw new Error("Add required.");
  return { ...input, device, task: { ...input.task, value: { ...input.task.value, progress: { ...parent, dependency_versions: intakeDependencyVersions(device, []) } } } };
}
describe("前置清洗废液位定位", () => {
  it("检查生成抬针候选，保留循环、预算及设备原值", () => {
    const input = fixture(), before = structuredClone(input), result = nextPreCleanPosition(input);
    expect(result).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { node_index: 2,
      total_steps: "100", delivered_steps: "0", clean_progress: { stage: CleanStage.Lift, node_id: fixtureId(230), cycle_index: 0, cycle_count: 1 } } });
    expect(input).toEqual(before); expect(result).not.toHaveProperty("command"); expect(Object.isFrozen(result.next_progress)).toBe(true);
  });
  it.each([
    { stage: CleanStage.Lift, next: CleanStage.Waste, command: { operation: NativeOperation.MoveZ, params: { dz: -100, z_version: 2 } } },
    { stage: CleanStage.Waste, next: CleanStage.Lower, command: { operation: NativeOperation.MoveXy, params: { dx: -36263, dy: -984, platform_version: 4 } } },
    { stage: CleanStage.Lower, next: CleanStage.IntakeValve, command: { operation: NativeOperation.MoveZ, params: { dz: 209100, z_version: 2 } } },
  ])("$stage 使用配置废液位的实际坐标", ({ stage, next, command }) => {
    const input = fixture(stage), before = structuredClone(input), result = nextPreCleanPosition(input);
    expect(result).toMatchObject({ kind: ExecutionUnitKind.Device, command, next_progress: { clean_progress: { stage: next, cycle_index: 0, node_id: fixtureId(230) },
      dependency_versions: { valve_version: 2, liquid_path_version: 7 } }, dependency_versions: { valve_version: 2, liquid_path_version: 7 } });
    expect(input).toEqual(before); expect(Object.isFrozen(result)).toBe(true);
  });
  it("零位移须停止已确认，未知停止生成 MZ0，缺版本则暂停", () => {
    const input = fixture(CleanStage.Lift), z = input.device.value.resources.Z;
    if (z.position.knowledge !== PhysicalKnowledge.Known) throw new Error("Known Z required.");
    const device = { ...input.device, value: { ...input.device.value, resources: { ...input.device.value.resources, Z: { ...z, position: { ...z.position, value: 0 } } } } };
    expect(nextPreCleanPosition(withDevice(input, device))).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { clean_progress: { stage: CleanStage.Waste } } });
    const unknown = { ...device, value: { ...device.value, resources: { ...device.value.resources, Z: { ...device.value.resources.Z, stopped: createActionContext().device.value.resources.Z.stopped } } } };
    expect(nextPreCleanPosition(withDevice(input, unknown))).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ, params: { dz: 0 } },
      next_progress: { clean_progress: { stage: CleanStage.Waste } } });
    const missing = { ...unknown, value: { ...unknown.value, resources: { ...unknown.value.resources, Z: { ...unknown.value.resources.Z, resource_version: null } } } };
    const current = withDevice(input, missing);
    expect(nextPreCleanPosition(current)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady, next_progress: current.task.value.progress });
  });
  it("非零余液和设备依赖变化阻止清洗推进", () => {
    const input = fixture(), path = input.device.value.liquid_path; if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known path required.");
    const nonempty = { ...input.device, value: { ...input.device.value, liquid_path: { ...path, syringe_contents: { ...path.syringe_contents,
      value: { ...path.syringe_contents.value, volume_nl: { numerator: "1", denominator: "1000" } } } } } };
    expect(nextPreCleanPosition(withDevice(input, nonempty))).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false, next_progress: input.task.value.progress });
    expect(nextPreCleanPosition({ ...input, device: { ...input.device, value: { ...input.device.value, device_state_version: input.device.value.device_state_version + 1 } } }))
      .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
  });
  it("针筒、阀和液路依赖各自变化时保留原进度", () => {
    const input = fixture(), value = input.device.value, path = value.liquid_path;
    if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known path required.");
    const pump = value.resources.SYRINGE;
    const devices: SimulationDeviceEntity[] = [
      { ...input.device, value: { ...value, resources: { ...value.resources, SYRINGE: { ...pump, resource_version: (pump.resource_version ?? 0) + 1 } } } },
      { ...input.device, value: { ...value, liquid_path: { ...path, valve: { ...path.valve, valve_version: 3 } } } },
      { ...input.device, value: { ...value, liquid_path: { ...path, version: path.version + 1 } } },
    ];
    for (const device of devices) {
      const result = nextPreCleanPosition({ ...input, device });
      expect(result).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false, next_progress: input.task.value.progress });
      expect(result).not.toHaveProperty("command");
    }
  });
  it("余量恢复候选与未决影响保持锁定", () => {
    const input = fixture(), path = input.device.value.liquid_path; if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known path required.");
    const contents = path.syringe_contents;
    const unknown: SimulationDeviceEntity = { ...input.device, value: { ...input.device.value, liquid_path: { ...path, knowledge: PhysicalKnowledge.Unknown,
      syringe_contents: { knowledge: PhysicalKnowledge.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: 1,
        unknown_reason: PhysicalUnknownReason.RecoveryRequired, candidate: { value: contents.value, basis: contents.basis, evidence_ids: contents.evidence_ids, device_state_version: contents.device_state_version } } } } };
    expect(nextPreCleanPosition(withDevice(input, unknown))).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    expect(nextPreCleanPosition({ ...input, device: { ...input.device, value: { ...input.device.value, unresolved_effects: [fixtureId(270)] } } }))
      .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
  });
  it("废液位缺失时暂停，错误清洗进度抛领域错误", () => {
    const input = fixture(), snapshot = input.task.value.snapshot, parent = input.task.value.progress;
    if (parent?.action !== ActionType.Add || !parent.clean_progress) throw new Error("Pre-clean required.");
    const clean = parent.clean_progress;
    expect(nextPreCleanPosition({ ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...snapshot,
      layout: { ...snapshot.layout, waste_positions: [] } } } } })).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed });
    expect(() => nextPreCleanPosition(fixture(CleanStage.IntakeValve))).toThrow(CleanPositionError);
    expect(() => nextPreCleanPosition({ ...input, task: { ...input.task, value: { ...input.task.value, progress: { ...parent,
      clean_progress: { ...clean, cycle_count: 2 } } } } })).toThrow(CleanPositionError);
    expect(() => nextPreCleanPosition({ ...input, task: { ...input.task, value: { ...input.task.value,
      progress: { ...parent, action_id: fixtureId(290) } } } })).toThrow(CleanPositionError);
    expect(() => nextPreCleanPosition({ ...input, task: { ...input.task, value: { ...input.task.value,
      progress: { ...parent, clean_progress: { ...clean, cycle_index: 1 } } } } })).toThrow(CleanPositionError);
  });
  it("专用上下文隔离调用方修改", () => {
    const input = fixture(), context = CleanPositionContext.create(input);
    Reflect.set(input.device.value, "unresolved_effects", [fixtureId(280)]);
    expect(context.device.value.unresolved_effects).toEqual([]); expect(Object.isFrozen(context.clean)).toBe(true);
  });
});
