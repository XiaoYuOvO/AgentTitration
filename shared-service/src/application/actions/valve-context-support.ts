import { CommunicationState, MotionMode, ReferenceKind } from "../../../../contracts/src/device-results.js";
import type { DeviceResource } from "../../../../contracts/src/device.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";

export enum WaterValveErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed", InvalidFact = "invalid_fact" }
export class WaterValveError extends Error {
  constructor(readonly code: WaterValveErrorCode, options?: ErrorOptions) { super(code, options); this.name = "WaterValveError"; }
}
export function requireValve(condition: boolean, code = WaterValveErrorCode.InvalidState): asserts condition { if (!condition) throw new WaterValveError(code); }
export function valveReady(device: SimulationDeviceEntity): boolean {
  const value = device.value, capability = value.capabilities.VALVE;
  return value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === PhysicalKnowledge.Known && value.armed.value && value.unresolved_effects.length === 0
    && capability.knowledge === PhysicalKnowledge.Known && capability.value;
}
export function valveAt(device: SimulationDeviceEntity, resource: DeviceResource.X | DeviceResource.Y | DeviceResource.Z, position: number): boolean {
  const axis = device.value.resources[resource];
  return axis.reference.knowledge === PhysicalKnowledge.Known && axis.reference.value !== ReferenceKind.None
    && axis.position.knowledge === PhysicalKnowledge.Known && axis.position.value === position
    && axis.stopped.knowledge === PhysicalKnowledge.Known && axis.stopped.value;
}
