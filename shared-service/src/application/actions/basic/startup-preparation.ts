import { Board, DeviceResource, NativeOperation, type ReferenceResource, type NativeCommandOf } from "../../../../../contracts/src/device.js";
import { CommunicationState, CounterSource, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import type { SimulationDevice } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { startupRequiredResources } from "../../../domain/startup-resources.js";
import { startupDependenciesReady, startupResourceReady } from "./startup-inspection.js";

export function startupMayResume(task: SimulationTaskEntity, device: SimulationDevice): boolean {
  const fixed = ValidatedTaskDefinition.capture(task)?.definition;
  return fixed !== undefined && supportedResources(fixed, device) !== null;
}
export type StartupPreparationCommand = NativeCommandOf<NativeOperation.Enable | NativeOperation.Arm | NativeOperation.Disarm | NativeOperation.Home>
  | Readonly<{ operation: NativeOperation.State; params: { readonly resource: DeviceResource.System | DeviceResource.Platform | DeviceResource.X | DeviceResource.Y | DeviceResource.Z } }>;
function startupRefresh(definition: ValidatedTaskDefinition, device: SimulationDevice, required: readonly ReferenceResource[]) {
  const axes = ([DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const).filter(axis => required.includes(axis));
  if (!axes.length || device.capabilities.PLATFORM.value !== true) return null;
  if (device.platform_version === null) return { operation: NativeOperation.State, params: { resource: DeviceResource.Platform } } as const;
  const resource = axes.find(axis => {
    const state = device.resources[axis], profile = definition.snapshot.resource_profiles[axis];
    return profile.capabilities.motion && profile.capabilities.counter && device.capabilities[axis].value === true
      && (state.reference.value === ReferenceKind.Manual || state.reference.value === ReferenceKind.Home)
      && (state.resource_version === null || state.board_position.value === null || state.counter_source === CounterSource.Unknown);
  });
  return resource ? { operation: NativeOperation.State, params: { resource } } as const : null;
}
function supportedResources(definition: ValidatedTaskDefinition, device: SimulationDevice) {
  if (device.unresolved_effects.length || device.comm_state !== CommunicationState.Synced || !device.communication_generation || device.protocol_state_version === null) return null;
  const idle = device.mode === MotionMode.Idle && device.armed.value === true;
  const unarmed = device.mode === MotionMode.Unarmed && device.armed.value === false;
  const resources = startupRequiredResources(definition.plan, definition.snapshot.actions.standalone_clean_route, definition.snapshot.actions.attached_clean_route, definition.snapshot.device_mode, definition.snapshot.actions.water_pre_clean_in_action);
  if (!idle && !unarmed) return null;
  const missing = resources.filter(resource => !startupResourceReady(device, definition.snapshot, resource));
  const ready = startupDependenciesReady(device, resources) && missing.every(resource => resource === DeviceResource.Z)
    && (!missing.length || canPrepareZ(definition, device));
  const refresh = ready ? null : startupRefresh(definition, device, resources);
  if (!ready && !refresh) return null;
  return { resources, refresh, prepareZ: missing.length > 0, idle, generation: device.communication_generation, version: device.protocol_state_version };
}
export function startupNextCommand(definition: ValidatedTaskDefinition, device: SimulationDevice): StartupPreparationCommand | null {
  const supported = supportedResources(definition, device);
  if (!supported || !supported.resources.length) return null;
  if (supported.refresh) return supported.refresh;
  const { resources, prepareZ, idle, generation, version } = supported, { snapshot } = definition;
  const boards = new Set(resources.map(resource => snapshot.resource_profiles[resource].board));
  const board = [Board.B1, Board.B2].find(item => boards.has(item) && device.board_enables?.[item]?.generation !== generation);
  if (board) {
    if (!idle) return { operation: NativeOperation.Enable, params: { board } };
    const checked = device.startup_disarm_check;
    if (!checked || checked.action_id !== definition.action_ids[0] || checked.device_state_version !== device.device_state_version)
      return { operation: NativeOperation.State, params: { resource: DeviceResource.System } };
    return { operation: NativeOperation.Disarm, params: { state_version: version } };
  }
  if (!idle) return { operation: NativeOperation.Arm, params: { state_version: version, profile_version: snapshot.profile_version } };
  if (!prepareZ) return null;
  const z = device.resources.Z, profile = snapshot.resource_profiles.Z;
  if (z.reference.value === ReferenceKind.Home) return { operation: NativeOperation.State, params: { resource: DeviceResource.Z } };
  return { operation: NativeOperation.Home, params: { group: DeviceResource.Z, speed_raw: profile.speed_raw, timeout_ms: profile.operation_timeout_ms } };
}
function canPrepareZ(definition: ValidatedTaskDefinition, device: SimulationDevice): boolean {
  const z = device.resources.Z, profile = definition.snapshot.resource_profiles.Z;
  const referenceMissing = z.reference.value === null || z.reference.value === ReferenceKind.None;
  const awaitingState = z.reference.value === ReferenceKind.Home && z.position.value === 0 && z.resource_version === null;
  return profile.capabilities.home && profile.capabilities.motion && profile.capabilities.counter && profile.home_group === DeviceResource.Z && device.capabilities.Z.value === true
    && device.z_home_capability?.generation === device.communication_generation && device.z_home_capability?.verified === true
    && device.platform_version !== null && (referenceMissing || awaitingState);
}
