import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { ShakeStage } from "../../../contracts/src/action-progress.js";
import { CommunicationState, CounterSource, MotionMode, ReferenceKind } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { PhysicalBasis, PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../contracts/src/simulation-device.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { nextShakeMotion, ShakeMotionErrorCode } from "../../src/application/actions/shake-motion.js";
import type { ShakeMotionInput } from "../../src/application/actions/shake-motion.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";

function fixture(direction = AxisDirection.Positive, max_delta = 500) {
  const base = createActionContext(), snapshot = base.task.value.snapshot;
  const definition = ValidatedTaskDefinition.create({ ...base.task, value: { ...base.task.value, snapshot: { ...snapshot,
    resource_profiles: { ...snapshot.resource_profiles, RACK: { ...snapshot.resource_profiles.RACK, direction,
      min_position: -1000, max_position: 1000, max_delta } } } } });
  if (!definition) throw new Error("Fixed task unavailable.");
  const known = <const T>(value: T) => ({ knowledge: PhysicalKnowledge.Known, value, basis: PhysicalBasis.OperatorDeclared,
    evidence_ids: [fixtureId(205)], device_state_version: 1, candidate: null, unknown_reason: null } as const);
  const device: SimulationDeviceEntity = { ...base.device, value: { ...base.device.value, comm_state: CommunicationState.Synced,
    communication_generation: fixtureId(901), protocol_state_version: 8, mode: MotionMode.Idle, armed: known(true),
    resources: { ...base.device.value.resources, RACK: { resource_version: 7, reference: known(ReferenceKind.Manual), position: known(80),
      board_position: known(80), stopped: known(true), counter_source: CounterSource.Command } },
    capabilities: { ...base.device.value.capabilities, RACK: known(true) } } };
  const input: ShakeMotionInput = { device, stage: ShakeStage.Outward, origin_steps: 80, expected_dependencies: null };
  return { base, definition, input };
}
function at(input: ShakeMotionInput, position: number, version = 8): ShakeMotionInput {
  const value = input.device.value, rack = value.resources.RACK;
  if (rack.position.knowledge !== PhysicalKnowledge.Known) throw new Error("Known fixture position required.");
  return { ...input, device: { ...input.device, value: { ...value,
    resources: { ...value.resources, RACK: { ...rack, resource_version: version, position: { ...rack.position, value: position } } } } } };
}
describe("振荡有限运动核心", () => {
  it.each([AxisDirection.Positive, AxisDirection.Negative])("方向%d固定起点生成一往一返并采用当前版本", direction => {
    const { definition, input } = fixture(direction), before = structuredClone(input);
    const outward = nextShakeMotion(definition, input);
    expect(outward).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.RackMove,
      params: { delta_steps: 100 * direction, speed_raw: 4000, rack_version: 7, timeout_ms: 60000 } },
      dependency_versions: { device_state_version: 1, resource_versions: { RACK: 7 }, platform_version: null, sources: [] } });
    const returned = nextShakeMotion(definition, { ...at(input, 80 + 100 * direction), stage: ShakeStage.Return });
    expect(returned).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.RackMove,
      params: { delta_steps: -100 * direction, rack_version: 8 } } });
    expect(input).toEqual(before); expect(Object.isFrozen(outward)).toBe(true);
    if (outward.kind !== ExecutionUnitKind.Device) throw new Error("Expected outward motion.");
    expect(Object.isFrozen(outward.command.params)).toBe(true);
  });
  it("缺少可信参考、运动许可或能力时暂停且不补准备", () => {
    const { base, definition, input } = fixture(), value = input.device.value;
    const devices: SimulationDeviceEntity[] = [
      { ...input.device, value: { ...value, armed: base.device.value.armed } },
      { ...input.device, value: { ...value, capabilities: { ...value.capabilities, RACK: base.device.value.capabilities.RACK } } },
      { ...input.device, value: { ...value, resources: { ...value.resources, RACK: { ...value.resources.RACK, reference: base.device.value.resources.RACK.reference } } } },
    ];
    for (const device of devices) expect(nextShakeMotion(definition, { ...input, device })).toEqual({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady, locked: false });
  });
  it("原依赖变化时拒绝旧版本候选", () => {
    const { definition, input } = fixture(), original = nextShakeMotion(definition, input);
    if (original.kind !== ExecutionUnitKind.Device) throw new Error("Expected motion.");
    const same = { ...input, expected_dependencies: original.dependency_versions };
    expect(nextShakeMotion(definition, same).kind).toBe(ExecutionUnitKind.Device);
    expect(nextShakeMotion(definition, at(same, 80))).toEqual({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
  });
  it("意外位置及重复往程不改变固定往返起点", () => {
    const { definition, input } = fixture();
    for (const position of [81, 180]) expect(nextShakeMotion(definition, at(input, position))).toEqual({
      kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
    expect(nextShakeMotion(definition, { ...at(input, 181), stage: ShakeStage.Return }).kind).toBe(ActionDecisionKind.Pause);
  });
  it("越过固定行程或单段上限时拒绝整个半程", () => {
    const { definition, input } = fixture();
    expect(nextShakeMotion(definition, { ...at(input, 950), origin_steps: 950 })).toEqual({
      kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
    const limited = fixture(AxisDirection.Positive, 50);
    expect(nextShakeMotion(limited.definition, limited.input)).toEqual({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
  });
  it("未决影响保留锁定且不生成运动", () => {
    const { definition, input } = fixture();
    expect(nextShakeMotion(definition, { ...input, device: { ...input.device, value: { ...input.device.value, unresolved_effects: [fixtureId(999)] } } }))
      .toEqual({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
  });
  it("无效固定起点在输入边界拒绝", () => {
    const { definition, input } = fixture();
    expect(() => nextShakeMotion(definition, { ...input, origin_steps: Number.NaN })).toThrow(expect.objectContaining({ code: ShakeMotionErrorCode.InvalidInput }));
  });
});
