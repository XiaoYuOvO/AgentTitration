import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { MotionMode, ReferenceKind } from "../../../../contracts/src/device-results.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { RuntimeDeviceCode, requireRuntimeDevice, type RuntimeDeviceCommands } from "./runtime-device-commands.js";

export async function confirmResidueReference(commands: RuntimeDeviceCommands, current: () => SimulationDeviceEntity,
  position: number, profileVersion: number, trace: Correlation, authorized: () => boolean): Promise<void> {
  const generation = current().value.communication_generation;
  const ready = () => {
    const { value } = current();
    requireRuntimeDevice(authorized() && value.communication_generation === generation && generation !== null
      && value.unresolved_effects.length === 0, RuntimeDeviceCode.DeviceNotReady);
    return value;
  };
  const query = (resource: DeviceResource.System | DeviceResource.Syringe) => {
    ready();
    return commands.execute({ operation: NativeOperation.State, params: { resource } }, true, undefined, trace);
  };
  await query(DeviceResource.System);
  await query(DeviceResource.Syringe);
  let state = ready();
  requireRuntimeDevice(state.resources.SYRINGE.stopped.value === true, RuntimeDeviceCode.DeviceNotReady);
  if (state.resources.SYRINGE.position.value !== position) {
    if (state.mode === MotionMode.Idle && state.armed.value && state.protocol_state_version !== null) {
      await commands.execute({ operation: NativeOperation.Disarm, params: { state_version: state.protocol_state_version } }, false, undefined, trace);
      await query(DeviceResource.System);
    }
    state = ready();
    requireRuntimeDevice(state.mode === MotionMode.Unarmed && state.armed.value === false && state.resources.SYRINGE.resource_version !== null,
      RuntimeDeviceCode.DeviceNotReady);
    await commands.execute({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Syringe, position_steps: position,
      resource_version: state.resources.SYRINGE.resource_version } }, true, undefined, trace);
    await query(DeviceResource.Syringe);
  }
  state = ready();
  const pump = state.resources.SYRINGE;
  requireRuntimeDevice(pump.reference.value === ReferenceKind.Manual && pump.position.value === position
    && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value, RuntimeDeviceCode.DeviceNotReady);
  if (state.mode === MotionMode.Unarmed) {
    requireRuntimeDevice(state.protocol_state_version !== null, RuntimeDeviceCode.DeviceNotReady);
    await commands.execute({ operation: NativeOperation.Arm, params: { state_version: state.protocol_state_version, profile_version: profileVersion } },
      true, undefined, trace);
  }
  state = ready();
  requireRuntimeDevice(state.mode === MotionMode.Idle && state.armed.value === true, RuntimeDeviceCode.DeviceNotReady);
}
