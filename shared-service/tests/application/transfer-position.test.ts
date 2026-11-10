import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../contracts/src/action-subprogress.js";
import { CommunicationState, CounterSource, Effect, EvidenceBasis, MotionMode, ReferenceKind, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import type { DeviceStateObservation } from "../../../contracts/src/device-state-commit.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { PhysicalBasis, PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../contracts/src/simulation-device.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { nextTransferPosition, nextTransferSafetyLift, TransferPositionDecisionKind, TransferPositionErrorCode } from "../../src/application/actions/transfer-position.js";
import type { TransferPositionInput } from "../../src/application/actions/transfer-position.js";
import { prepareDeviceStateCommit } from "../../src/application/device/prepare-device-state.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";

function fixture(stage: TransferStage = TransferStage.Lift, x = 0, y = 0, z = 100) {
  const base = createActionContext(), definition = ValidatedTaskDefinition.create(base.task);
  if (!definition) throw new Error("Fixed task unavailable.");
  const known = <const T>(value: T) => ({ knowledge: PhysicalKnowledge.Known, value, basis: PhysicalBasis.OperatorDeclared,
    evidence_ids: [fixtureId(205)], device_state_version: 1, candidate: null, unknown_reason: null } as const);
  const axis = (value: number) => ({ resource_version: 2, reference: known(ReferenceKind.Manual), position: known(value),
    board_position: known(value), counter_source: CounterSource.Command, stopped: known(true) });
  const device: SimulationDeviceEntity = { ...base.device, value: { ...base.device.value, comm_state: CommunicationState.Synced,
    communication_generation: fixtureId(901), protocol_state_version: 8, platform_version: 4, mode: MotionMode.Idle, armed: known(true),
    resources: { ...base.device.value.resources, X: axis(x), Y: axis(y), Z: axis(z) },
    capabilities: { ...base.device.value.capabilities, X: known(true), Y: known(true), Z: known(true), PLATFORM: known(true) } } };
  const progress: TransferProgress = { stage, direction: TransferDirection.Dispense, location: { kind: TransferLocationKind.Target, tube_id: 0 },
    selected_steps: "100", confirmed_steps: "0", source_id: fixtureId(41), batch_id: fixtureId(51), calibration_id: fixtureId(71), calibration_version: 1,
    node_id: fixtureId(202), pending_unit_id: null };
  const input: TransferPositionInput = { device, progress, request: { kind: TransferLocationKind.Target, tube_id: 0 }, expected_dependencies: null };
  return { base, definition, input };
}
function observed(device: SimulationDeviceEntity, observation: DeviceStateObservation, id: number): SimulationDeviceEntity {
  return prepareDeviceStateCommit({ device, commit_id: fixtureId(2000 + id), evidence: { event_id: fixtureId(3000 + id), fact: {
    operation_id: fixtureId(4000 + id), originating_service_instance_id: fixtureId(900), originating_communication_generation: fixtureId(901),
    observed_communication_generation: fixtureId(901), pico_request_id: id, observed_at: "2026-01-01T00:00:00.000Z",
    evidence_id: fixtureId(5000 + id), fact_key: `position/${id}`, observation,
  } } }).changes[0].replacement;
}
describe("取排液定位阶段决策", () => {
  it.each([
    { stage: TransferStage.Lift, z: 100, next: TransferStage.Move, dz: -100 },
    { stage: TransferStage.Lower, z: 0, next: TransferStage.Valve, dz: 104550 },
    { stage: TransferStage.LiftAfter, z: 104550, next: TransferStage.Done, dz: -104550 },
  ])("$stage 使用Z当前版本生成相对运动并保留确认量", ({ stage, z, next, dz }) => {
    const { definition, input } = fixture(stage, 0, 0, z), before = structuredClone(input);
    const result = nextTransferPosition(definition, input);
    expect(result).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ,
      params: { dz, z_version: 2, speed_raw: 500, timeout_ms: 60000 } }, next_progress: { ...input.progress, stage: next },
      dependency_versions: { device_state_version: 1, resource_versions: { X: 2, Y: 2, Z: 2 }, platform_version: 4 } });
    expect(input).toEqual(before); expect(Object.isFrozen(result)).toBe(true); expect(Object.isFrozen(result.next_progress)).toBe(true);
  });
  it("平移采用两轴速度、较短期限与当前平台版本", () => {
    const { base, input } = fixture(TransferStage.Move, 10, -20, 0), snapshot = base.task.value.snapshot;
    const definition = ValidatedTaskDefinition.create({ ...base.task, value: { ...base.task.value, snapshot: { ...snapshot, resource_profiles: {
      ...snapshot.resource_profiles, X: { ...snapshot.resource_profiles.X, speed_raw: 300, operation_timeout_ms: 2000 },
      Y: { ...snapshot.resource_profiles.Y, speed_raw: 600, operation_timeout_ms: 1000 } } } } });
    if (!definition) throw new Error("Fixed task unavailable.");
    expect(nextTransferPosition(definition, input)).toMatchObject({ kind: ExecutionUnitKind.Device,
      command: { operation: NativeOperation.MoveXy, params: { dx: -39242, dy: -984, sx: 300, sy: 600, timeout_ms: 1000, platform_version: 4 } },
      next_progress: { ...input.progress, stage: TransferStage.Lower } });
  });
  it.each([
    { stage: TransferStage.Lift, x: 0, y: 0, z: 0, next: TransferStage.Move },
    { stage: TransferStage.Move, x: -39232, y: -1004, z: 0, next: TransferStage.Lower },
    { stage: TransferStage.Lower, x: 0, y: 0, z: 104550, next: TransferStage.Valve },
    { stage: TransferStage.LiftAfter, x: 0, y: 0, z: 0, next: TransferStage.Done },
  ])("$stage 已到位时只生成进度候选，不要求未使用的版本", ({ stage, x, y, z, next }) => {
    const { definition, input } = fixture(stage, x, y, z), device = input.device;
    const result = nextTransferPosition(definition, { ...input, device: { ...device, value: { ...device.value, platform_version: null,
      resources: { ...device.value.resources, Z: { ...device.value.resources.Z, resource_version: null } } } } });
    expect(result).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { ...input.progress, stage: next } });
    expect(result).not.toHaveProperty("command");
  });
  it("安全高度、未知参考、许可与非零运动缺版本时暂停且不补动作", () => {
    const { definition, input, base } = fixture(TransferStage.Move, 0, 0, 0), value = input.device.value;
    const zPosition = value.resources.Z.position;
    if (zPosition.knowledge !== PhysicalKnowledge.Known) throw new Error("Expected known Z position.");
    const devices: SimulationDeviceEntity[] = [
      { ...input.device, value: { ...value, resources: { ...value.resources, Z: { ...value.resources.Z, position: { ...zPosition, value: 1 } } } } },
      { ...input.device, value: { ...value, resources: { ...value.resources, X: { ...value.resources.X, reference: base.device.value.resources.X.reference } } } },
      { ...input.device, value: { ...value, armed: base.device.value.armed } },
      { ...input.device, value: { ...value, platform_version: null } },
    ];
    for (const device of devices) expect(nextTransferPosition(definition, { ...input, device })).toMatchObject({
      kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady, locked: false, next_progress: input.progress });
    const lift = fixture();
    expect(nextTransferPosition(lift.definition, { ...lift.input, device: { ...lift.input.device, value: { ...lift.input.device.value,
      resources: { ...lift.input.device.value.resources, Z: { ...lift.input.device.value.resources.Z, resource_version: null } } } } }))
      .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady });
  });
  it.each([
    { stage: TransferStage.Lift, z: 0 }, { stage: TransferStage.Move, z: 0 },
    { stage: TransferStage.Lower, z: 104550 }, { stage: TransferStage.LiftAfter, z: 0 },
  ])("$stage 零位移仍拒绝许可关闭、未知参考及能力撤销", ({ stage, z }) => {
    const { base, definition, input } = fixture(stage, -39232, -1004, z), value = input.device.value;
    const armed = value.armed, capability = value.capabilities.Z;
    if (armed.knowledge !== PhysicalKnowledge.Known || capability.knowledge !== PhysicalKnowledge.Known) throw new Error("Expected known readiness.");
    const devices: SimulationDeviceEntity[] = [
      { ...input.device, value: { ...value, armed: { ...armed, value: false } } },
      { ...input.device, value: { ...value, resources: { ...value.resources, Z: { ...value.resources.Z, reference: base.device.value.resources.Z.reference } } } },
      { ...input.device, value: { ...value, capabilities: { ...value.capabilities, Z: { ...capability, value: false } } } },
    ];
    if (stage === TransferStage.Move) {
      const position = value.resources.Z.position, platform = value.capabilities.PLATFORM;
      if (position.knowledge !== PhysicalKnowledge.Known || platform.knowledge !== PhysicalKnowledge.Known) throw new Error("Expected known platform.");
      devices.push({ ...input.device, value: { ...value, resources: { ...value.resources, Z: { ...value.resources.Z, position: { ...position, value: 1 } } } } },
        { ...input.device, value: { ...value, capabilities: { ...value.capabilities, PLATFORM: { ...platform, value: false } } } });
    }
    for (const device of devices) expect(nextTransferPosition(definition, { ...input, device })).toMatchObject({
      kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady, next_progress: input.progress });
    const snapshot = base.task.value.snapshot;
    const disabled = ValidatedTaskDefinition.create({ ...base.task, value: { ...base.task.value, snapshot: { ...snapshot,
      resource_profiles: { ...snapshot.resource_profiles, Z: { ...snapshot.resource_profiles.Z,
        capabilities: { ...snapshot.resource_profiles.Z.capabilities, motion: false } } } } } });
    if (!disabled) throw new Error("Fixed task unavailable.");
    expect(nextTransferPosition(disabled, input)).toMatchObject({ kind: ActionDecisionKind.Pause,
      reason: PauseReason.DeviceNotReady, next_progress: input.progress });
  });
  it("安全抬针的零步运动进入阀阶段，缺版本时保留原进度", () => {
    const { base, definition, input } = fixture(TransferStage.Lift, 0, 0, 0), z = input.device.value.resources.Z, stopped = z.stopped;
    if (stopped.knowledge !== PhysicalKnowledge.Known) throw new Error("Known initial stop required.");
    for (const state of [base.device.value.resources.Z.stopped, { ...stopped, value: false }]) {
      const device = { ...input.device, value: { ...input.device.value, resources: { ...input.device.value.resources, Z: { ...z, stopped: state } } } };
      expect(nextTransferSafetyLift(definition, { ...input, device })).toMatchObject({ kind: ExecutionUnitKind.Device,
        command: { operation: NativeOperation.MoveZ, params: { dz: 0, z_version: 2 } }, next_progress: { ...input.progress, stage: TransferStage.Valve } });
      const missing = { ...device, value: { ...device.value, resources: { ...device.value.resources, Z: { ...device.value.resources.Z, resource_version: null } } } };
      expect(nextTransferSafetyLift(definition, { ...input, device: missing })).toMatchObject({ kind: ActionDecisionKind.Pause,
        reason: PauseReason.DeviceNotReady, next_progress: input.progress });
    }
  });
  it.each([DeviceResource.Z, DeviceResource.X] as const)("%s 零位移仅在停止已确认时推进，否则生成零步运动", axis => {
    const { base, definition, input } = fixture(axis === DeviceResource.Z ? TransferStage.Lift : TransferStage.Move, -39232, -1004, 0), value = input.device.value;
    expect(nextTransferPosition(definition, input).kind).toBe(TransferPositionDecisionKind.Advance);
    const resource = value.resources[axis], stopped = resource.stopped;
    if (stopped.knowledge !== PhysicalKnowledge.Known) throw new Error("Known initial stop required.");
    for (const state of [base.device.value.resources[axis].stopped, { ...stopped, value: false }]) {
      const current = { ...value, resources: { ...value.resources, [axis]: { ...resource, stopped: state } } };
      expect(nextTransferPosition(definition, { ...input, device: { ...input.device, value: current } })).toMatchObject({ kind: ExecutionUnitKind.Device,
        command: axis === DeviceResource.Z ? { operation: NativeOperation.MoveZ, params: { dz: 0 } } : { operation: NativeOperation.MoveXy, params: { dx: 0, dy: 0 } } });
      const missing = axis === DeviceResource.Z ? { ...current, resources: { ...current.resources, Z: { ...current.resources.Z, resource_version: null } } } : { ...current, platform_version: null };
      expect(nextTransferPosition(definition, { ...input, device: { ...input.device, value: missing } })).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady });
    }
  });
  it.each([DeviceResource.X, DeviceResource.Y] as const)("%s平移限制独立生效，另一轴零位移仍可正常定位", axis => {
    const { base, definition, input } = fixture(TransferStage.Move,
      axis === DeviceResource.X ? 0 : -39232, axis === DeviceResource.Y ? 0 : -1004, 0);
    const normal = nextTransferPosition(definition, input);
    expect(normal).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveXy,
      params: { dx: axis === DeviceResource.X ? -39232 : 0, dy: axis === DeviceResource.Y ? -1004 : 0 } } });
    const snapshot = base.task.value.snapshot, profile = snapshot.resource_profiles[axis];
    for (const configuration of [{ ...profile, max_delta: 1 }, { ...profile, speed_raw: 0 },
      { ...profile, speed_raw: 10001, max_speed: 20000 }, { ...profile, operation_timeout_ms: 60001 }]) {
      const limited = ValidatedTaskDefinition.create({ ...base.task, value: { ...base.task.value,
        snapshot: { ...snapshot, resource_profiles: { ...snapshot.resource_profiles, [axis]: configuration } } } });
      if (!limited) throw new Error("Fixed task unavailable.");
      expect(nextTransferPosition(limited, input)).toMatchObject({ kind: ActionDecisionKind.Pause,
        reason: PauseReason.PreconditionFailed, next_progress: input.progress });
    }
    const value = input.device.value, resource = value.resources[axis], position = resource.position;
    if (position.knowledge !== PhysicalKnowledge.Known) throw new Error("Expected known axis.");
    expect(nextTransferPosition(definition, { ...input, device: { ...input.device, value: { ...value,
      resources: { ...value.resources, [axis]: { ...resource, position: { ...position, value: 2000000 } } } } } }))
      .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, next_progress: input.progress });
  });
  it("保存依赖相同时允许决策，任一定位依赖变化即暂停，未决影响保持锁定", () => {
    const { definition, input } = fixture(), initial = nextTransferPosition(definition, input);
    if (initial.kind === ActionDecisionKind.Pause) throw new Error("Initial position decision failed.");
    const expected_dependencies = initial.dependency_versions, value = input.device.value;
    expect(nextTransferPosition(definition, { ...input, expected_dependencies })).toEqual(initial);
    for (const current of [{ ...value, device_state_version: 2 }, { ...value, platform_version: 5 },
      { ...value, resources: { ...value.resources, Z: { ...value.resources.Z, resource_version: 3 } } }]) {
      expect(nextTransferPosition(definition, { ...input, expected_dependencies, device: { ...input.device, value: current } }))
        .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, next_progress: input.progress });
    }
    expect(nextTransferPosition(definition, { ...input, expected_dependencies, device: { ...input.device,
      value: { ...value, device_state_version: 2, unresolved_effects: [fixtureId(999)] } } }))
      .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true, next_progress: input.progress });
  });
  it("当前行程、单段位移、速度与期限限制失败时不生成运动", () => {
    const { base, input } = fixture(), snapshot = base.task.value.snapshot, profile = snapshot.resource_profiles.Z;
    for (const configuration of [{ ...profile, max_delta: 50 }, { ...profile, speed_raw: 0 }, { ...profile, operation_timeout_ms: 60001 }]) {
      const definition = ValidatedTaskDefinition.create({ ...base.task, value: { ...base.task.value,
        snapshot: { ...snapshot, resource_profiles: { ...snapshot.resource_profiles, Z: configuration } } } });
      if (!definition) throw new Error("Fixed task unavailable.");
      expect(nextTransferPosition(definition, input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed });
    }
    const outside = fixture(TransferStage.Lift, 0, 0, 2000000);
    expect(nextTransferPosition(outside.definition, outside.input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed });
  });
  it("已有在途单元、位置身份错误及非定位阶段不能构造", () => {
    const { definition, input } = fixture();
    for (const progress of [{ ...input.progress, pending_unit_id: fixtureId(999) }, { ...input.progress, stage: TransferStage.Valve },
      { ...input.progress, location: { kind: TransferLocationKind.Target, tube_id: 99 } }] as const) {
      expect(() => nextTransferPosition(definition, { ...input, progress })).toThrowError(expect.objectContaining({ code: TransferPositionErrorCode.InvalidInput }));
    }
  });
  it("抬针后补平台版本再平移，补Z明细后下针，终态投影与进度候选保持一致", () => {
    const { definition, input } = fixture();
    const lift = nextTransferPosition(definition, input);
    expect(lift.kind).toBe(ExecutionUnitKind.Device);
    let device = observed(input.device, { kind: ObservationKind.Terminal, result: { operation: NativeOperation.MoveZ,
      result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.Full, basis: EvidenceBasis.Software,
      payload: { resource_version: 4, requested_steps: -100, sent_steps: -100, board_delta: -100 } } }, 1);
    const moving = { ...input, device, progress: lift.next_progress };
    expect(nextTransferPosition(definition, moving)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady });
    device = observed(device, { kind: ObservationKind.Terminal, result: { operation: NativeOperation.State,
      result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.None, basis: EvidenceBasis.Software,
      payload: { state_version: 10, platform_version: 6, x_ref: ReferenceKind.Manual, x_est: 0,
        y_ref: ReferenceKind.Manual, y_est: 0, z_ref: ReferenceKind.Manual, z_est: 0, z_safe: true } } }, 2);
    const move = nextTransferPosition(definition, { ...moving, device });
    expect(move).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveXy } });
    device = observed(device, { kind: ObservationKind.Terminal, result: { operation: NativeOperation.MoveXy,
      result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.Full, basis: EvidenceBasis.Software,
      payload: { platform_version: 8, dx_requested: -39232, dy_requested: -1004, dx_sent: -39232, dy_sent: -1004,
        xl_board_delta: -39232, xr_board_delta: -39232, y_board_delta: -1004 } } }, 3);
    const lowering = { ...input, device, progress: move.next_progress };
    expect(nextTransferPosition(definition, lowering)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady });
    device = observed(device, { kind: ObservationKind.ResourceState, resource: DeviceResource.Z, state: { state_version: 12, resource_version: 4,
      ref_kind: ReferenceKind.Manual, estimated_steps: 0, board_steps: 0, board_source: CounterSource.Command, output_us: null,
      busy: false, age_ms: 0, fault_code: "NONE" } }, 4);
    const lower = nextTransferPosition(definition, { ...lowering, device });
    expect(lower).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ, params: { dz: 104550, z_version: 4 } },
      next_progress: { stage: TransferStage.Valve, confirmed_steps: "0" } });
    expect(input.progress.stage).toBe(TransferStage.Lift); expect(device.value.resources.Z.position.value).toBe(0);
  });
});
