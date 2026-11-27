import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import { ShakeStage } from "../../../../../contracts/src/action-progress.js";
import { DependencyVersionsSchema } from "../../../../../contracts/src/action-subprogress.js";
import type { DependencyVersions } from "../../../../../contracts/src/action-subprogress.js";
import type { DeepReadonly } from "../../../../../contracts/src/common.js";
import { MAX_MOTOR_SPEED, DeviceResource, NativeCommandSchema, NativeOperation, Steps } from "../../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../../contracts/src/device.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { PauseReason } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";

type Stage = ShakeStage.Outward | ShakeStage.Return;
export type ShakeMotionInput = DeepReadonly<{ device: SimulationDeviceEntity; stage: Stage;
  origin_steps: number; expected_dependencies: DependencyVersions | null }>;
const inputKeys = Object.freeze({ device: true, stage: true, origin_steps: true, expected_dependencies: true } satisfies Readonly<Record<keyof ShakeMotionInput, true>>);
type Pause = Readonly<{ kind: ActionDecisionKind.Pause }> & (
  Readonly<{ reason: PauseReason.DeviceUnknown; locked: true }>
  | Readonly<{ reason: PauseReason.DeviceNotReady | PauseReason.PreconditionFailed; locked: false }>);
export type ShakeMotionDecision = Pause | Readonly<{ kind: ExecutionUnitKind.Device;
  command: NativeCommandOf<NativeOperation.RackMove>; dependency_versions: DependencyVersions }>;
export enum ShakeMotionErrorCode { InvalidInput = "invalid_input" }
export class ShakeMotionError extends Error {
  readonly code = ShakeMotionErrorCode.InvalidInput;
  constructor() { super(ShakeMotionErrorCode.InvalidInput); this.name = "ShakeMotionError"; }
}
const validDevice = createValidator(SimulationDeviceEntitySchema), validOrigin = createValidator(Steps);
const validDependencies = createValidator(DependencyVersionsSchema), validCommand = createValidator(NativeCommandSchema);
function validInput(input: ShakeMotionInput): boolean {
  if (typeof input !== "object" || input === null || Object.keys(input).some(key => !Object.hasOwn(inputKeys, key))) return false;
  return validDevice(input.device).valid && validOrigin(input.origin_steps).valid && Object.hasOwn(handlers, input.stage)
    && (input.expected_dependencies === null || validDependencies(input.expected_dependencies).valid);
}
function pause(reason: Pause["reason"]): Pause {
  return reason === PauseReason.DeviceUnknown ? { kind: ActionDecisionKind.Pause, reason, locked: true }
    : { kind: ActionDecisionKind.Pause, reason, locked: false };
}
function systemReady(device: SimulationDeviceEntity["value"]): boolean {
  return device.comm_state === CommunicationState.Synced && device.communication_generation !== null && device.mode === MotionMode.Idle
    && device.armed.knowledge === StateCertainty.Known && device.armed.value;
}
function referenceReady(rack: SimulationDeviceEntity["value"]["resources"]["RACK"]): boolean {
  return rack.reference.knowledge === StateCertainty.Known && rack.reference.value !== ReferenceKind.None
    && rack.stopped.knowledge === StateCertainty.Known && rack.stopped.value;
}
function rackReady(device: SimulationDeviceEntity["value"]): Readonly<{ position: number; version: number }> | Pause {
  const rack = device.resources.RACK, capability = device.capabilities.RACK;
  if (capability.knowledge !== StateCertainty.Known || !capability.value || !referenceReady(rack)) return pause(PauseReason.DeviceNotReady);
  if (rack.position.knowledge !== StateCertainty.Known || rack.resource_version === null) return pause(PauseReason.DeviceNotReady);
  return { position: rack.position.value, version: rack.resource_version };
}
class ShakeMotionContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly input: ShakeMotionInput,
    readonly position: number, private readonly version: number) { Object.freeze(this); }
  static create(definition: ValidatedTaskDefinition, input: ShakeMotionInput): ShakeMotionContext | Pause {
    if (!(definition instanceof ValidatedTaskDefinition) || !validInput(input)
      || input.device.entity_id !== input.device.value.device_id) throw new ShakeMotionError();
    const copy = immutableCopy(input), device = copy.device.value;
    if (device.unresolved_effects.length !== 0) return pause(PauseReason.DeviceUnknown);
    if (!systemReady(device) || !definition.snapshot.resource_profiles.RACK.capabilities.motion) return pause(PauseReason.DeviceNotReady);
    const ready = rackReady(device); if ("kind" in ready) return ready;
    const context = new ShakeMotionContext(definition, copy, ready.position, ready.version);
    return copy.expected_dependencies !== null && !sameValue(copy.expected_dependencies, context.dependencies())
      ? pause(PauseReason.PreconditionFailed) : context;
  }
  dependencies(): DependencyVersions {
    return { device_state_version: this.input.device.value.device_state_version, resource_versions: { [DeviceResource.Rack]: this.version },
      platform_version: null, valve_version: null, liquid_path_version: null, sources: [] };
  }
  get end(): number {
    return this.input.origin_steps + this.definition.snapshot.actions.shake.half_stroke_steps * this.definition.snapshot.resource_profiles.RACK.direction;
  }
  private settingsReady(): boolean {
    const profile = this.definition.snapshot.resource_profiles.RACK, speed = this.definition.snapshot.actions.shake.speed_raw;
    return speed >= 1 && speed <= MAX_MOTOR_SPEED && speed >= profile.min_speed && speed <= profile.max_speed && profile.operation_timeout_ms <= 60000;
  }
  motion(start: number, target: number): ShakeMotionDecision {
    const profile = this.definition.snapshot.resource_profiles.RACK, speed = this.definition.snapshot.actions.shake.speed_raw, delta = target - start;
    const within = (position: number) => position >= profile.min_position && position <= profile.max_position;
    if (this.position !== start || !within(start) || !within(target) || Math.abs(delta) > profile.max_delta) return pause(PauseReason.PreconditionFailed);
    if (!this.settingsReady()) return pause(PauseReason.PreconditionFailed);
    const command: NativeCommandOf<NativeOperation.RackMove> = { operation: NativeOperation.RackMove,
      params: { delta_steps: delta, speed_raw: speed, rack_version: this.version, timeout_ms: profile.operation_timeout_ms } };
    return validCommand(command).valid ? { kind: ExecutionUnitKind.Device, command, dependency_versions: this.dependencies() } : pause(PauseReason.PreconditionFailed);
  }
}
abstract class ShakeMotionHandler { abstract next(context: ShakeMotionContext): ShakeMotionDecision; }
class OutwardHandler extends ShakeMotionHandler {
  override next(context: ShakeMotionContext): ShakeMotionDecision { return context.motion(context.input.origin_steps, context.end); }
}
class ReturnHandler extends ShakeMotionHandler {
  override next(context: ShakeMotionContext): ShakeMotionDecision { return context.motion(context.end, context.input.origin_steps); }
}
const handlers: Readonly<Record<Stage, ShakeMotionHandler>> = Object.freeze({
  [ShakeStage.Outward]: new OutwardHandler(), [ShakeStage.Return]: new ReturnHandler(),
});
export function nextShakeMotion(definition: ValidatedTaskDefinition, input: ShakeMotionInput): ShakeMotionDecision {
  const context = ShakeMotionContext.create(definition, input);
  return immutableCopy(context instanceof ShakeMotionContext ? handlers[context.input.stage].next(context) : context);
}
