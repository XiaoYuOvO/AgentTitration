import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { ReferenceKind } from "../../../../contracts/src/device-results.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import type { JournalWriter } from "../persistence/journal-writer.js";
import { RuntimeDeviceCode, RuntimeDeviceCommands, requireRuntimeDevice as check } from "./runtime-device-commands.js";

type Options = Readonly<{ commands: RuntimeDeviceCommands; writer: JournalWriter; snapshot: SimulationSnapshot; device_id: string }>;
export class RuntimeRackPreparation {
  constructor(private readonly options: Options) {}
  private current() { return this.options.writer.readDevice(this.options.device_id)!.value; }
  async reference(): Promise<void> {
    const { commands, snapshot } = this.options;
    await commands.execute({ operation: NativeOperation.Capabilities, params: { page: 8 } }, true);
    check(this.current().capabilities.RACK.value === true && snapshot.resource_profiles.RACK.capabilities.motion, RuntimeDeviceCode.DeviceNotReady);
    await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Rack } }, true);
    const version = this.current().resources.RACK.resource_version; check(version !== null, RuntimeDeviceCode.DeviceNotReady);
    await commands.execute({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Rack, position_steps: 0, resource_version: version } });
    await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Rack } }, true);
  }
  async confirmStop(): Promise<void> {
    const { commands, snapshot } = this.options, version = this.current().resources.RACK.resource_version;
    check(version !== null, RuntimeDeviceCode.DeviceNotReady);
    await commands.execute({ operation: NativeOperation.RackMove, params: { delta_steps: 0, speed_raw: snapshot.actions.shake.speed_raw,
      rack_version: version, timeout_ms: snapshot.resource_profiles.RACK.operation_timeout_ms } }, true);
  }
  requireReady(): void {
    const current = this.current(), rack = current.resources.RACK;
    check(current.capabilities.RACK.value === true && rack.resource_version !== null && rack.reference.value === ReferenceKind.Manual
      && rack.position.value === 0 && rack.stopped.value === true, RuntimeDeviceCode.DeviceNotReady);
  }
}
