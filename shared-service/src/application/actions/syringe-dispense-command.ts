import { CommunicationState, MotionMode, ReferenceKind } from "../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { immutableCopy } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { requirePump, WaterPumpErrorCode } from "./pump-context-support.js";

function readyDevice(device: SimulationDeviceEntity): boolean {
  const value = device.value, capability = value.capabilities.SYRINGE;
  return value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === PhysicalKnowledge.Known && value.armed.value && value.unresolved_effects.length === 0
    && capability.knowledge === PhysicalKnowledge.Known && capability.value;
}
export function atDispenseTarget(device: SimulationDeviceEntity, target: ReturnType<ValidatedTaskDefinition["resolvePosition"]>): boolean {
  return ([DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const).every((resource, index) => {
    const axis = device.value.resources[resource];
    return axis.reference.knowledge === PhysicalKnowledge.Known && axis.reference.value !== ReferenceKind.None
      && axis.stopped.knowledge === PhysicalKnowledge.Known && axis.stopped.value && axis.position.knowledge === PhysicalKnowledge.Known
      && axis.position.value === [target.x_steps, target.y_steps, target.z_steps][index];
  });
}
function motionParameters(profile: SimulationSnapshot["resource_profiles"][DeviceResource.Syringe], position: number, steps: bigint) {
  const delta = -steps * BigInt(profile.direction), current = BigInt(position), target = current + delta;
  requirePump(delta >= -2147483648n && delta <= 2147483647n && steps <= BigInt(profile.max_delta), WaterPumpErrorCode.PreconditionFailed);
  requirePump(current >= BigInt(profile.min_position) && current <= BigInt(profile.max_position) && target >= BigInt(profile.min_position) && target <= BigInt(profile.max_position), WaterPumpErrorCode.PreconditionFailed);
  requirePump(profile.speed_raw >= 1 && profile.speed_raw <= 10000 && profile.speed_raw >= profile.min_speed && profile.speed_raw <= profile.max_speed
    && profile.operation_timeout_ms >= 1 && profile.operation_timeout_ms <= 60000, WaterPumpErrorCode.PreconditionFailed);
  return { delta_steps: Number(delta), speed_raw: profile.speed_raw, timeout_ms: profile.operation_timeout_ms };
}
export function requireSyringeDispenseReady(fixed: ValidatedTaskDefinition, device: SimulationDeviceEntity) {
  const pump = device.value.resources.SYRINGE, path = device.value.liquid_path, profile = fixed.snapshot.resource_profiles.SYRINGE, valve = fixed.snapshot.actions.transfer_valve;
  requirePump(pump.resource_version !== null && pump.reference.knowledge === PhysicalKnowledge.Known && pump.reference.value !== ReferenceKind.None
    && pump.position.knowledge === PhysicalKnowledge.Known && pump.stopped.knowledge === PhysicalKnowledge.Known && pump.stopped.value, WaterPumpErrorCode.PreconditionFailed);
  requirePump(profile.capabilities.motion && readyDevice(device), WaterPumpErrorCode.PreconditionFailed);
  requirePump(valve !== undefined && path.valve.valve_version !== null && path.valve.output_us.knowledge === PhysicalKnowledge.Known
    && path.valve.output_us.value === valve.dispense_us, WaterPumpErrorCode.PreconditionFailed);
  const position = pump.position.value;
  requirePump(position >= profile.min_position && position <= profile.max_position, WaterPumpErrorCode.PreconditionFailed);
  return { profile, position, pump_version: pump.resource_version, valve_version: path.valve.valve_version };
}
export function syringeDispenseCommand(fixed: ValidatedTaskDefinition, device: SimulationDeviceEntity, steps: bigint): NativeCommandOf<NativeOperation.PumpMove> {
  const { profile, position, pump_version, valve_version } = requireSyringeDispenseReady(fixed, device);
  const parameters = motionParameters(profile, position, steps);
  return immutableCopy({ operation: NativeOperation.PumpMove, params: { ...parameters, pump: DeviceResource.Syringe, pump_version, valve_version } });
}
