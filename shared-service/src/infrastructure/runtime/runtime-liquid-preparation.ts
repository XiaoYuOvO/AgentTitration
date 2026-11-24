import { randomUUID } from "node:crypto";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { TerminalCode } from "../../../../contracts/src/device-results.js";
import { WriteStatus } from "../../../../contracts/src/journal.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { prepareSimulationLiquidReset } from "../../application/device/prepare-simulation-liquid-reset.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";
import { RuntimeDeviceCode, RuntimeDeviceCommands, requireRuntimeDevice } from "./runtime-device-commands.js";

type Options = Readonly<{ commands: RuntimeDeviceCommands; writer: AuthoritativeJournalStore; snapshot: SimulationSnapshot; device_id: string; service_instance_id: string }>;
const syringeResources = [DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe] as const;
export class RuntimeMotionAndLiquidPreparation {
  constructor(private readonly options: Options) {}
  private current() { return this.options.writer.peekDevice(this.options.device_id)!; }
  async references(syringeOnly = false): Promise<void> {
    const resources = syringeOnly ? syringeResources : [...syringeResources, DeviceResource.Water] as const;
    const { commands } = this.options;
    for (const page of syringeOnly ? [0, 1, 2, 3, 4, 9] : [0, 1, 2, 3, 4, 5, 9, 11]) await commands.execute({ operation: NativeOperation.Capabilities, params: { page } }, true);
    const capabilities = this.current().value.capabilities;
    requireRuntimeDevice(([...resources, DeviceResource.Platform, DeviceResource.Valve, ...(syringeOnly ? [] : [DeviceResource.ParSyringeWater] as const)] as const).every(resource => capabilities[resource].value === true), RuntimeDeviceCode.DeviceNotReady);
    for (const resource of resources) {
      await commands.execute({ operation: NativeOperation.State, params: { resource } }, true);
      const version = this.current().value.resources[resource].resource_version;
      requireRuntimeDevice(version !== null, RuntimeDeviceCode.DeviceNotReady);
      await commands.execute({ operation: NativeOperation.Reference, params: { resource, position_steps: 0, resource_version: version } });
    }
    await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Platform } }, true);
    for (const resource of resources) await commands.execute({ operation: NativeOperation.State, params: { resource } }, true);
  }
  async resetLiquidState(): Promise<void> {
    const { commands, snapshot, writer, service_instance_id } = this.options, configuration = snapshot.actions.transfer_valve;
    requireRuntimeDevice(configuration !== undefined, RuntimeDeviceCode.DeviceNotReady);
    const valve = await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Valve } });
    requireRuntimeDevice(valve.operation === NativeOperation.State && valve.result_code === TerminalCode.Ok && "resource_version" in valve.payload, RuntimeDeviceCode.StateEvidenceUnavailable);
    await commands.execute({ operation: NativeOperation.Valve, params: { pulse_width_us: configuration.dispense_us, settle_ms: configuration.settle_ms,
      valve_version: valve.payload.resource_version } }, true);
    const device = this.current(), communication_generation = device.value.communication_generation;
    requireRuntimeDevice(communication_generation !== null, RuntimeDeviceCode.DeviceNotReady);
    const draft = prepareSimulationLiquidReset({ device, inventories: snapshot.sources.map(source => writer.peekInventory(source.source_id)!),
      unfinished_task_ids: writer.unfinishedTaskIds(), service_instance_id, communication_generation, commit_id: randomUUID(), operation_id: randomUUID(), reset_event_id: randomUUID() });
    requireRuntimeDevice((await writer.commit(draft)).status === WriteStatus.Durable, RuntimeDeviceCode.StateNotDurable);
  }
}
