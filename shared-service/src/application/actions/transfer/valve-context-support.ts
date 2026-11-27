import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import type { SimulationSnapshot } from "../../../../../contracts/src/simulation-snapshot.js";
import type { DeviceResource } from "../../../../../contracts/src/device.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";

export enum ValveContextErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed", InvalidFact = "invalid_fact" }
export class ValveContextError extends Error {
  constructor(readonly code: ValveContextErrorCode, options?: ErrorOptions) { super(code, options); this.name = "ValveContextError"; }
}
export function requireValve(condition: boolean, code = ValveContextErrorCode.InvalidState): asserts condition { if (!condition) throw new ValveContextError(code); }
export function valveReady(device: SimulationDeviceEntity): boolean {
  const value = device.value, capability = value.capabilities.VALVE;
  return value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === StateCertainty.Known && value.armed.value && value.unresolved_effects.length === 0
    && capability.knowledge === StateCertainty.Known && capability.value;
}
export function isAxisAtPosition(device: SimulationDeviceEntity, resource: DeviceResource.X | DeviceResource.Y | DeviceResource.Z, position: number): boolean {
  const axis = device.value.resources[resource];
  return axis.reference.knowledge === StateCertainty.Known && axis.reference.value !== ReferenceKind.None
    && axis.position.knowledge === StateCertainty.Known && axis.position.value === position
    && axis.stopped.knowledge === StateCertainty.Known && axis.stopped.value;
}
export function isZReadyForLateralTravel(device: SimulationDeviceEntity, snapshot: SimulationSnapshot): boolean {
  const axis = device.value.resources.Z;
  return axis.reference.knowledge === StateCertainty.Known && axis.reference.value !== ReferenceKind.None
    && axis.position.knowledge === StateCertainty.Known && axis.position.value <= (snapshot.z_geometry?.lateral_max_steps ?? 0)
    && axis.stopped.knowledge === StateCertainty.Known && axis.stopped.value;
}
