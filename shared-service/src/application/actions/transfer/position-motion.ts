import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import { DependencyVersionsSchema, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { DependencyVersions, TransferPositionRequest } from "../../../../../contracts/src/action-subprogress.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { MAX_MOTOR_SPEED, DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationSnapshot } from "../../../../../contracts/src/simulation-snapshot.js";
import { PauseReason } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { isZReadyForLateralTravel } from "./valve-context-support.js";
import { lateralTravelZ, TransferLocationError } from "../../../domain/transfer-location.js";
import type { ResolvedTransferPosition } from "../../../domain/transfer-location.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";

export enum TransferPositionErrorCode { InvalidInput = "invalid_input" }
export class TransferPositionError extends Error {
  readonly code = TransferPositionErrorCode.InvalidInput;
  constructor() { super(TransferPositionErrorCode.InvalidInput); this.name = "TransferPositionError"; }
}
export enum TransferPositionDecisionKind { Advance = "advance" }
export type PositionStage = TransferStage.Lift | TransferStage.Move | TransferStage.Lower | TransferStage.PostLift;
type PositionAxis = DeviceResource.X | DeviceResource.Y | DeviceResource.Z;
type PositionCommand = NativeCommandOf<NativeOperation.MoveXy | NativeOperation.MoveZ>;
export type PositionMotionDecision =
  | Readonly<{ kind: ExecutionUnitKind.Device; command: PositionCommand; dependency_versions: DependencyVersions }>
  | Readonly<{ kind: TransferPositionDecisionKind.Advance; dependency_versions: DependencyVersions }>
  | Readonly<{ kind: ActionDecisionKind.Pause }> & (
    Readonly<{ reason: PauseReason.DeviceUnknown; locked: true }>
    | Readonly<{ reason: PauseReason.DeviceNotReady | PauseReason.PreconditionFailed; locked: false }>);
export type PositionMotionInput = Readonly<{ device: SimulationDeviceEntity; stage: PositionStage;
  request: TransferPositionRequest | null; expected_dependencies: DependencyVersions | null }>;
const validateDevice = createValidator(SimulationDeviceEntitySchema);
const validateDependencies = createValidator(DependencyVersionsSchema), axes = Object.freeze([DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const);
export function positionDependencyVersions(entity: SimulationDeviceEntity): DependencyVersions {
  const device = entity.value, resource_versions: Partial<Record<PositionAxis, number>> = {};
  for (const axis of axes) { const version = device.resources[axis].resource_version; if (version !== null) resource_versions[axis] = version; }
  return { device_state_version: device.device_state_version, resource_versions, platform_version: device.platform_version,
    valve_version: null, liquid_path_version: null, sources: [] };
}
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
export function isPositionStage(stage: TransferStage): stage is PositionStage { return Object.hasOwn(handlers, stage); }
function fixedPosition(definition: ValidatedTaskDefinition, request: TransferPositionRequest): ResolvedTransferPosition {
  try { return definition.resolvePosition(request); }
  catch (error) { if (error instanceof TransferLocationError) throw new TransferPositionError(); throw error; }
}
function validConfiguration(profile: SimulationSnapshot["resource_profiles"][PositionAxis]): boolean {
  return profile.speed_raw >= 1 && profile.speed_raw <= MAX_MOTOR_SPEED && profile.speed_raw >= profile.min_speed && profile.speed_raw <= profile.max_speed
    && profile.operation_timeout_ms >= 1 && profile.operation_timeout_ms <= 60000;
}
function withinMotion(current: number, target: number, delta: number, profile: SimulationSnapshot["resource_profiles"][PositionAxis]): boolean {
  return current >= profile.min_position && current <= profile.max_position && target >= profile.min_position && target <= profile.max_position
    && delta >= -2147483648 && delta <= 2147483647 && Math.abs(delta) <= profile.max_delta;
}
export class PositionMotionContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly input: PositionMotionInput,
    private readonly fixed_target: ResolvedTransferPosition | null) { Object.freeze(this); }
  get target(): ResolvedTransferPosition { check(this.fixed_target !== null); return this.fixed_target; }
  static create(definition: ValidatedTaskDefinition, input: PositionMotionInput): PositionMotionContext {
    check(definition instanceof ValidatedTaskDefinition && validateDevice(input.device).valid);
    check(input.expected_dependencies === null || validateDependencies(input.expected_dependencies).valid);
    check(input.device.entity_id === input.device.value.device_id && isPositionStage(input.stage));
    check(input.request !== null || input.stage === TransferStage.Lift);
    const copied = immutableCopy(input);
    return new PositionMotionContext(definition, copied, copied.request === null ? null : fixedPosition(definition, copied.request));
  }
  dependencies(): DependencyVersions { return positionDependencyVersions(this.input.device); }
  ready(resources: readonly PositionAxis[]): boolean {
    const device = this.input.device.value;
    return device.comm_state === CommunicationState.Synced && device.communication_generation !== null && device.mode === MotionMode.Idle
      && device.armed.knowledge === StateCertainty.Known && device.armed.value && resources.every(axis => this.readyAxis(axis));
  }
  private readyAxis(axis: PositionAxis): boolean {
    const device = this.input.device.value, resource = device.resources[axis], capability = device.capabilities[axis];
    return resource.reference.knowledge === StateCertainty.Known && resource.reference.value !== ReferenceKind.None
      && resource.position.knowledge === StateCertainty.Known && capability.knowledge === StateCertainty.Known && capability.value
      && this.definition.snapshot.resource_profiles[axis].capabilities.motion;
  }
  stopped(axis: PositionAxis): boolean { const value = this.input.device.value.resources[axis].stopped; return value.knowledge === StateCertainty.Known && value.value; }
  position(axis: PositionAxis): number { const position = this.input.device.value.resources[axis].position; check(position.knowledge === StateCertainty.Known); return position.value; }
  parameters(axis: PositionAxis, target: number) {
    const profile = this.definition.snapshot.resource_profiles[axis], current = this.position(axis), delta = target - current;
    return validConfiguration(profile) && withinMotion(current, target, delta, profile) ? { delta, speed: profile.speed_raw, timeout: profile.operation_timeout_ms } : null;
  }
  pause(reason: PauseReason.DeviceNotReady | PauseReason.PreconditionFailed | PauseReason.DeviceUnknown): PositionMotionDecision {
    const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
    return { kind: ActionDecisionKind.Pause, ...state };
  }
  advance(): PositionMotionDecision { return { kind: TransferPositionDecisionKind.Advance, dependency_versions: this.dependencies() }; }
  motion(command: PositionCommand): PositionMotionDecision { return { kind: ExecutionUnitKind.Device, command, dependency_versions: this.dependencies() }; }
  decide(): PositionMotionDecision {
    if (this.input.device.value.unresolved_effects.length !== 0) return immutableCopy(this.pause(PauseReason.DeviceUnknown));
    if (this.input.expected_dependencies !== null && !sameValue(this.input.expected_dependencies, this.dependencies())) return immutableCopy(this.pause(PauseReason.PreconditionFailed));
    return immutableCopy(handlers[this.input.stage].next(this));
  }
}
abstract class PositionStageHandler { abstract next(context: PositionMotionContext): PositionMotionDecision; }
abstract class ZPositionHandler extends PositionStageHandler {
  protected abstract target(context: PositionMotionContext): number;
  override next(context: PositionMotionContext): PositionMotionDecision {
    if (!context.ready([DeviceResource.Z])) return context.pause(PauseReason.DeviceNotReady);
    const parameters = context.parameters(DeviceResource.Z, this.target(context));
    if (parameters === null) return context.pause(PauseReason.PreconditionFailed);
    if (parameters.delta === 0 && context.stopped(DeviceResource.Z)) return context.advance();
    const version = context.input.device.value.resources.Z.resource_version;
    if (version === null) return context.pause(PauseReason.DeviceNotReady);
    return context.motion({ operation: NativeOperation.MoveZ, params: { dz: parameters.delta, speed_raw: parameters.speed,
      timeout_ms: parameters.timeout, z_version: version } });
  }
}
class LiftHandler extends ZPositionHandler {
  protected override target(context: PositionMotionContext): number {
    const limit = context.definition.snapshot.z_geometry?.lateral_max_steps ?? 0;
    return lateralTravelZ(context.position(DeviceResource.Z), limit);
  }
}
class LowerHandler extends ZPositionHandler { protected override target(context: PositionMotionContext): number { return context.target.z_steps; } }
class MoveHandler extends PositionStageHandler {
  override next(context: PositionMotionContext): PositionMotionDecision {
    if (!context.ready(axes) || !isZReadyForLateralTravel(context.input.device, context.definition.snapshot)) return context.pause(PauseReason.DeviceNotReady);
    const device = context.input.device.value;
    if (device.capabilities.PLATFORM.knowledge !== StateCertainty.Known || !device.capabilities.PLATFORM.value) return context.pause(PauseReason.DeviceNotReady);
    const x = context.parameters(DeviceResource.X, context.target.x_steps), y = context.parameters(DeviceResource.Y, context.target.y_steps);
    if (x === null || y === null) return context.pause(PauseReason.PreconditionFailed);
    if (x.delta === 0 && y.delta === 0 && context.stopped(DeviceResource.X) && context.stopped(DeviceResource.Y)) return context.advance();
    if (device.platform_version === null) return context.pause(PauseReason.DeviceNotReady);
    const limit = context.definition.snapshot.z_geometry?.lateral_max_steps ?? 0;
    return context.motion({ operation: NativeOperation.MoveXy, params: { dx: x.delta, dy: y.delta, sx: x.speed, sy: y.speed,
      timeout_ms: Math.min(x.timeout, y.timeout), platform_version: device.platform_version, ...(limit > 0 && { z_max_steps: limit }) } });
  }
}
const handlers: { readonly [S in PositionStage]: PositionStageHandler } = Object.freeze({
  [TransferStage.Lift]: new LiftHandler(), [TransferStage.Move]: new MoveHandler(),
  [TransferStage.Lower]: new LowerHandler(), [TransferStage.PostLift]: new LiftHandler(),
});
