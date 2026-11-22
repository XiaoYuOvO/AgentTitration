import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { pumpPositionInRange } from "../../../domain/pump-motion-limits.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { AddDispenseLiftContext } from "../../actions/add-dispense-lift.js";
import type { DropwiseDispenseLiftContext } from "../../actions/dropwise-dispense-lift.js";
import { isAxisAtPosition } from "../../actions/valve-context-support.js";

type Pump = DeviceResource.Syringe | DeviceResource.Water;
function armedAndIdle({ value }: SimulationDeviceEntity) {
  return value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === StateCertainty.Known && value.armed.value;
}
export function transferDeviceReady(device: SimulationDeviceEntity) {
  return armedAndIdle(device) && device.value.unresolved_effects.length === 0;
}
function pumpMotionReady(device: SimulationDeviceEntity, definition: ValidatedTaskDefinition, resource: Pump) {
  const { reference } = device.value.resources[resource], capability = device.value.capabilities[resource];
  return reference.knowledge === StateCertainty.Known && reference.value !== ReferenceKind.None && capability.knowledge === StateCertainty.Known
    && capability.value && definition.snapshot.resource_profiles[resource].capabilities.motion;
}
export function stoppedPumpPosition(device: SimulationDeviceEntity, definition: ValidatedTaskDefinition, resource: Pump = DeviceResource.Syringe) {
  const pump = device.value.resources[resource];
  if (!pumpMotionReady(device, definition, resource) || pump.stopped.knowledge !== StateCertainty.Known || !pump.stopped.value) return null;
  return pump.position.knowledge === StateCertainty.Known ? pump.position.value : null;
}
export function transferPumpPosition(device: SimulationDeviceEntity, definition: ValidatedTaskDefinition, resource: Pump = DeviceResource.Syringe) {
  const position = stoppedPumpPosition(device, definition, resource), profile = definition.snapshot.resource_profiles[resource];
  if (position === null || device.value.resources[resource].resource_version === null || !pumpPositionInRange(profile, position)) return null;
  return position;
}
export function batchPositionReady(context: AddDispenseLiftContext | DropwiseDispenseLiftContext) {
  if (context.preconditionFailure() !== null || !armedAndIdle(context.device)) return false;
  const target = context.definition.resolvePosition(context.request);
  return isAxisAtPosition(context.device, DeviceResource.X, target.x_steps) && isAxisAtPosition(context.device, DeviceResource.Y, target.y_steps)
    && isAxisAtPosition(context.device, DeviceResource.Z, 0) && pumpMotionReady(context.device, context.definition, DeviceResource.Syringe);
}
