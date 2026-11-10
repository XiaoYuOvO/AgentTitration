import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { DependencyVersionsSchema, TransferProgressSchema, TransferStage, TransferPositionRequestSchema } from "../../../../contracts/src/action-subprogress.js";
import type { DependencyVersions, TransferProgress, TransferPositionRequest } from "../../../../contracts/src/action-subprogress.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { TransferLocationError } from "../../domain/transfer-location.js";
import type { ResolvedTransferPosition } from "../../domain/transfer-location.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";

export enum TransferPositionErrorCode { InvalidInput = "invalid_input" }
export class TransferPositionError extends Error {
  readonly code = TransferPositionErrorCode.InvalidInput;
  constructor() { super(TransferPositionErrorCode.InvalidInput); this.name = "TransferPositionError"; }
}
export enum TransferPositionDecisionKind { Advance = "advance" }
type PositionStage = TransferStage.Lift | TransferStage.Move | TransferStage.Lower | TransferStage.LiftAfter;
type PositionAxis = DeviceResource.X | DeviceResource.Y | DeviceResource.Z;
type PositionCommand = NativeCommandOf<NativeOperation.MoveXy | NativeOperation.MoveZ>;
type Candidate = Readonly<{ next_progress: TransferProgress; dependency_versions: DependencyVersions }>;
export type TransferPositionDecision =
  | Candidate & Readonly<{ kind: ExecutionUnitKind.Device; command: PositionCommand }>
  | Candidate & Readonly<{ kind: TransferPositionDecisionKind.Advance }>
  | Readonly<{ kind: ActionDecisionKind.Pause; next_progress: TransferProgress }> & (
    Readonly<{ reason: PauseReason.DeviceUnknown; locked: true }>
    | Readonly<{ reason: PauseReason.DeviceNotReady | PauseReason.PreconditionFailed; locked: false }>);
export type TransferPositionInput = Readonly<{ device: SimulationDeviceEntity; progress: TransferProgress;
  request: TransferPositionRequest; expected_dependencies: DependencyVersions | null }>;
const validateDevice = createValidator(SimulationDeviceEntitySchema), validateProgress = createValidator(TransferProgressSchema);
const validateRequest = createValidator(TransferPositionRequestSchema), validateDependencies = createValidator(DependencyVersionsSchema);
const axes = Object.freeze([DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const);
export function positionDependencyVersions(entity: SimulationDeviceEntity): DependencyVersions {
  const device = entity.value, resource_versions: Partial<Record<PositionAxis, number>> = {};
  for (const axis of axes) { const version = device.resources[axis].resource_version; if (version !== null) resource_versions[axis] = version; }
  return { device_state_version: device.device_state_version, resource_versions, platform_version: device.platform_version,
    valve_version: null, liquid_path_version: null, sources: [] };
}
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
function positionStage(stage: TransferStage): stage is PositionStage { return Object.hasOwn(handlers, stage); }
function fixedPosition(definition: ValidatedTaskDefinition, request: TransferPositionRequest): ResolvedTransferPosition {
  try { return definition.resolvePosition(request); }
  catch (error) { if (error instanceof TransferLocationError) throw new TransferPositionError(); throw error; }
}
function validConfiguration(profile: SimulationSnapshot["resource_profiles"][PositionAxis]): boolean {
  return profile.speed_raw >= 1 && profile.speed_raw <= 10000 && profile.speed_raw >= profile.min_speed && profile.speed_raw <= profile.max_speed
    && profile.operation_timeout_ms >= 1 && profile.operation_timeout_ms <= 60000;
}
function withinMotion(current: number, target: number, delta: number, profile: SimulationSnapshot["resource_profiles"][PositionAxis]): boolean {
  return current >= profile.min_position && current <= profile.max_position && target >= profile.min_position && target <= profile.max_position
    && delta >= -2147483648 && delta <= 2147483647 && Math.abs(delta) <= profile.max_delta;
}
type PositionStateInput = Omit<TransferPositionInput, "request">;
class TransferPositionContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly input: PositionStateInput,
    readonly stage: PositionStage, private readonly fixed_target: ResolvedTransferPosition | null) { Object.freeze(this); }
  get target(): ResolvedTransferPosition { check(this.fixed_target !== null); return this.fixed_target; }
  private static checked(definition: ValidatedTaskDefinition, input: PositionStateInput): Readonly<{ copied: PositionStateInput; stage: PositionStage }> {
    check(definition instanceof ValidatedTaskDefinition && validateDevice(input.device).valid && validateProgress(input.progress).valid);
    check(input.expected_dependencies === null || validateDependencies(input.expected_dependencies).valid);
    check(input.device.entity_id === input.device.value.device_id && input.progress.pending_unit_id === null && positionStage(input.progress.stage));
    return { copied: immutableCopy(input), stage: input.progress.stage };
  }
  static create(definition: ValidatedTaskDefinition, input: TransferPositionInput): TransferPositionContext {
    const { copied, stage } = this.checked(definition, input);
    check(validateRequest(input.request).valid);
    check(Object.entries(copied.progress.location).every(([key, value]) => Object.hasOwn(input.request, key) && Reflect.get(input.request, key) === value));
    return new TransferPositionContext(definition, copied, stage, fixedPosition(definition, input.request));
  }
  static safetyLift(definition: ValidatedTaskDefinition, input: PositionStateInput): TransferPositionContext {
    const { copied, stage } = this.checked(definition, input); check(stage === TransferStage.Lift);
    return new TransferPositionContext(definition, copied, TransferStage.Lift, null);
  }
  dependencies(): DependencyVersions { return positionDependencyVersions(this.input.device); }
  ready(resources: readonly PositionAxis[]): boolean {
    const device = this.input.device.value;
    return device.comm_state === CommunicationState.Synced && device.communication_generation !== null && device.mode === MotionMode.Idle
      && device.armed.knowledge === PhysicalKnowledge.Known && device.armed.value && resources.every(axis => this.readyAxis(axis));
  }
  private readyAxis(axis: PositionAxis): boolean {
    const device = this.input.device.value, resource = device.resources[axis], capability = device.capabilities[axis];
    return resource.reference.knowledge === PhysicalKnowledge.Known && resource.reference.value !== ReferenceKind.None
      && resource.position.knowledge === PhysicalKnowledge.Known && capability.knowledge === PhysicalKnowledge.Known && capability.value
      && this.definition.snapshot.resource_profiles[axis].capabilities.motion;
  }
  stopped(axis: PositionAxis): boolean {
    const value = this.input.device.value.resources[axis].stopped;
    return value.knowledge === PhysicalKnowledge.Known && value.value;
  }
  position(axis: PositionAxis): number {
    const position = this.input.device.value.resources[axis].position;
    check(position.knowledge === PhysicalKnowledge.Known); return position.value;
  }
  parameters(axis: PositionAxis, target: number) {
    const profile = this.definition.snapshot.resource_profiles[axis], current = this.position(axis), delta = target - current;
    return validConfiguration(profile) && withinMotion(current, target, delta, profile)
      ? { delta, speed: profile.speed_raw, timeout: profile.operation_timeout_ms } : null;
  }
  pause(reason: PauseReason.DeviceNotReady | PauseReason.PreconditionFailed | PauseReason.DeviceUnknown): TransferPositionDecision {
    const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
    return { kind: ActionDecisionKind.Pause, next_progress: this.input.progress, ...state };
  }
  advance(stage: TransferStage): TransferPositionDecision {
    return { kind: TransferPositionDecisionKind.Advance, next_progress: { ...this.input.progress, stage }, dependency_versions: this.dependencies() };
  }
  motion(command: PositionCommand, stage: TransferStage): TransferPositionDecision {
    return { kind: ExecutionUnitKind.Device, command, next_progress: { ...this.input.progress, stage }, dependency_versions: this.dependencies() };
  }
}
abstract class PositionStageHandler { abstract next(context: TransferPositionContext): TransferPositionDecision; }
abstract class ZPositionHandler extends PositionStageHandler {
  protected abstract target(context: TransferPositionContext): number;
  protected abstract readonly nextStage: TransferStage;
  override next(context: TransferPositionContext): TransferPositionDecision {
    if (!context.ready([DeviceResource.Z])) return context.pause(PauseReason.DeviceNotReady);
    const parameters = context.parameters(DeviceResource.Z, this.target(context));
    if (parameters === null) return context.pause(PauseReason.PreconditionFailed);
    if (parameters.delta === 0 && context.stopped(DeviceResource.Z)) return context.advance(this.nextStage);
    const version = context.input.device.value.resources.Z.resource_version;
    if (version === null) return context.pause(PauseReason.DeviceNotReady);
    return context.motion({ operation: NativeOperation.MoveZ, params: { dz: parameters.delta, speed_raw: parameters.speed,
      timeout_ms: parameters.timeout, z_version: version } }, this.nextStage);
  }
}
class LiftHandler extends ZPositionHandler {
  protected override readonly nextStage = TransferStage.Move;
  protected override target(): number { return 0; }
}
class SafetyLiftHandler extends ZPositionHandler {
  protected override readonly nextStage = TransferStage.Valve;
  protected override target(): number { return 0; }
}
class LowerHandler extends ZPositionHandler {
  protected override readonly nextStage = TransferStage.Valve;
  protected override target(context: TransferPositionContext): number { return context.target.z_steps; }
}
class LiftAfterHandler extends ZPositionHandler {
  protected override readonly nextStage = TransferStage.Done;
  protected override target(): number { return 0; }
}
class MoveHandler extends PositionStageHandler {
  override next(context: TransferPositionContext): TransferPositionDecision {
    if (!context.ready(axes) || context.position(DeviceResource.Z) !== 0) return context.pause(PauseReason.DeviceNotReady);
    const device = context.input.device.value;
    if (device.capabilities.PLATFORM.knowledge !== PhysicalKnowledge.Known || !device.capabilities.PLATFORM.value) return context.pause(PauseReason.DeviceNotReady);
    const x = context.parameters(DeviceResource.X, context.target.x_steps), y = context.parameters(DeviceResource.Y, context.target.y_steps);
    if (x === null || y === null) return context.pause(PauseReason.PreconditionFailed);
    if (x.delta === 0 && y.delta === 0 && context.stopped(DeviceResource.X) && context.stopped(DeviceResource.Y)) return context.advance(TransferStage.Lower);
    if (device.platform_version === null) return context.pause(PauseReason.DeviceNotReady);
    return context.motion({ operation: NativeOperation.MoveXy, params: { dx: x.delta, dy: y.delta, sx: x.speed, sy: y.speed,
      timeout_ms: Math.min(x.timeout, y.timeout), platform_version: device.platform_version } }, TransferStage.Lower);
  }
}
const handlers: { readonly [S in PositionStage]: PositionStageHandler } = Object.freeze({
  [TransferStage.Lift]: new LiftHandler(), [TransferStage.Move]: new MoveHandler(),
  [TransferStage.Lower]: new LowerHandler(), [TransferStage.LiftAfter]: new LiftAfterHandler(),
});
const safetyLiftHandler = new SafetyLiftHandler();
function decidePosition(context: TransferPositionContext, handler: PositionStageHandler): TransferPositionDecision {
  if (context.input.device.value.unresolved_effects.length !== 0) return immutableCopy(context.pause(PauseReason.DeviceUnknown));
  if (context.input.expected_dependencies !== null && !sameValue(context.input.expected_dependencies, context.dependencies())) {
    return immutableCopy(context.pause(PauseReason.PreconditionFailed));
  }
  return immutableCopy(handler.next(context));
}
export function nextTransferPosition(definition: ValidatedTaskDefinition, input: TransferPositionInput): TransferPositionDecision {
  const context = TransferPositionContext.create(definition, input); return decidePosition(context, handlers[context.stage]);
}
export function nextTransferSafetyLift(definition: ValidatedTaskDefinition, input: PositionStateInput): TransferPositionDecision {
  return decidePosition(TransferPositionContext.safetyLift(definition, input), safetyLiftHandler);
}
