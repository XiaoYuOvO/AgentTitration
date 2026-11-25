import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../../contracts/src/device.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationSnapshot } from "../../../../../contracts/src/simulation-snapshot.js";
import { immutableCopy } from "../../../domain/collections.js";
import { pumpDeltaInRange, pumpPositionInRange, pumpTimingInRange } from "../../../domain/pump-motion-limits.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { needleTransferValve } from "../../../domain/needle-transfer-valve.js";
import { requirePump, PumpContextErrorCode } from "./pump-context-support.js";

function readyDevice(device: SimulationDeviceEntity): boolean {
  const value = device.value, capability = value.capabilities.SYRINGE;
  return value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === StateCertainty.Known && value.armed.value && value.unresolved_effects.length === 0
    && capability.knowledge === StateCertainty.Known && capability.value;
}
export function atDispenseTarget(device: SimulationDeviceEntity, target: ReturnType<ValidatedTaskDefinition["resolvePosition"]>): boolean {
  return ([DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const).every((resource, index) => {
    const axis = device.value.resources[resource];
    return axis.reference.knowledge === StateCertainty.Known && axis.reference.value !== ReferenceKind.None
      && axis.stopped.knowledge === StateCertainty.Known && axis.stopped.value && axis.position.knowledge === StateCertainty.Known
      && axis.position.value === [target.x_steps, target.y_steps, target.z_steps][index];
  });
}
function speedRawFor(
  fixed: ValidatedTaskDefinition,
  profile: SimulationSnapshot["resource_profiles"][DeviceResource.Syringe],
  targetFlowMlMin?: number,
): number {
  if (targetFlowMlMin === undefined || !Number.isFinite(targetFlowMlMin) || targetFlowMlMin <= 0) return profile.speed_raw;
  const calibration = fixed.snapshot.calibrations.SYRINGE;
  const stepsPerMl = Number(calibration.reference_steps) / (Number(calibration.reference_nl) / 1e6);
  const stepsPerSec = (targetFlowMlMin * stepsPerMl) / 60;
  const ratio = calibration.steps_per_sec_per_raw
    ? Number(calibration.steps_per_sec_per_raw.numerator) / Number(calibration.steps_per_sec_per_raw.denominator)
    : 1;
  const raw = Math.round(stepsPerSec / ratio);
  const lower = Math.max(1, profile.min_speed);
  const upper = Math.min(10000, profile.max_speed);
  return Math.min(upper, Math.max(lower, raw));
}
function motionParameters(
  fixed: ValidatedTaskDefinition,
  profile: SimulationSnapshot["resource_profiles"][DeviceResource.Syringe],
  position: number,
  steps: bigint,
  targetFlowMlMin?: number,
) {
  const delta = -steps * BigInt(profile.direction), current = BigInt(position), target = current + delta;
  const speed_raw = speedRawFor(fixed, profile, targetFlowMlMin);
  requirePump(pumpDeltaInRange(profile, steps, delta), PumpContextErrorCode.PreconditionFailed);
  requirePump(pumpPositionInRange(profile, current) && pumpPositionInRange(profile, target), PumpContextErrorCode.PreconditionFailed);
  requirePump(pumpTimingInRange(profile, speed_raw), PumpContextErrorCode.PreconditionFailed);
  return { delta_steps: Number(delta), speed_raw, timeout_ms: profile.operation_timeout_ms };
}
export function requireSyringeDispenseReady(fixed: ValidatedTaskDefinition, device: SimulationDeviceEntity) {
  const pump = device.value.resources.SYRINGE, path = device.value.liquid_path, profile = fixed.snapshot.resource_profiles.SYRINGE;
  const valve = needleTransferValve(fixed.snapshot.actions);
  requirePump(pump.resource_version !== null && pump.reference.knowledge === StateCertainty.Known && pump.reference.value !== ReferenceKind.None
    && pump.position.knowledge === StateCertainty.Known && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value, PumpContextErrorCode.PreconditionFailed);
  requirePump(profile.capabilities.motion && readyDevice(device), PumpContextErrorCode.PreconditionFailed);
  requirePump(valve !== undefined && path.valve.valve_version !== null && path.valve.output_us.knowledge === StateCertainty.Known
    && path.valve.output_us.value === valve.dispense_us, PumpContextErrorCode.PreconditionFailed);
  const position = pump.position.value;
  requirePump(position >= profile.min_position && position <= profile.max_position, PumpContextErrorCode.PreconditionFailed);
  return { profile, position, pump_version: pump.resource_version, valve_version: path.valve.valve_version };
}
export function syringeDispenseCommand(fixed: ValidatedTaskDefinition, device: SimulationDeviceEntity, steps: bigint, targetFlowMlMin?: number): NativeCommandOf<NativeOperation.PumpMove> {
  const { profile, position, pump_version, valve_version } = requireSyringeDispenseReady(fixed, device);
  const parameters = motionParameters(fixed, profile, position, steps, targetFlowMlMin);
  return immutableCopy({ operation: NativeOperation.PumpMove, params: { ...parameters, pump: DeviceResource.Syringe, pump_version, valve_version } });
}
