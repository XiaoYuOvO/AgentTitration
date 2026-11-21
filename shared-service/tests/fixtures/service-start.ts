import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { RuntimeDeviceCommands } from "../../src/infrastructure/runtime/runtime-device-commands.js";
import { RuntimeRackPreparation } from "../../src/infrastructure/runtime/runtime-rack-preparation.js";
import { vi } from "vitest";
import { ServiceApplication } from "../../src/application/service-application.js";
import type { ServiceApplicationOptions } from "../../src/application/service-application.js";
import { ShakeDriver } from "../../src/application/tasks/actions/shake-driver.js";
import { StartupDriver } from "../../src/application/tasks/actions/startup-driver.js";
import { serviceDropwiseRuntime } from "./service-dropwise.js";

export async function serviceStartRuntime(rack = false) {
  const env = await serviceDropwiseRuntime();
  async function prepareRack() {
    const device_id = env.input.device.entity_id, snapshot = env.input.task.value.snapshot;
    const commands = new RuntimeDeviceCommands({ device: env.port, policy: env.policy, writer: env.writer, device_id, snapshot_refs: env.deviceOptions.snapshot_refs });
    const version = () => env.writer.peekDevice(device_id)!.value.protocol_state_version!;
    const reference = new RuntimeRackPreparation({ commands, writer: env.writer, device_id, snapshot });
    await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
    await commands.execute({ operation: NativeOperation.Disarm, params: { state_version: version() } }, true);
    await reference.reference();
    await commands.execute({ operation: NativeOperation.Arm, params: { state_version: version(), profile_version: snapshot.profile_version } }, true);
    await reference.confirmStop(); reference.requireReady();
    await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
  }
  if (rack) await prepareRack();
  const factory = vi.fn<NonNullable<ServiceApplicationOptions["start_factory"]>>(candidate =>
    new StartupDriver({ ...env.deviceOptions, store: candidate.store }));
  const options: ServiceApplicationOptions = { ...env.options,
    start_factory: factory, shake_factory: candidate => new ShakeDriver({ ...env.deviceOptions, store: candidate.store }),
    hasTaskUnitRegistration: task => env.writer.hasTaskUnitRegistration(task) };
  const app = new ServiceApplication(options);
  const close = async () => { try { await app.drain(); } finally { await env.close(); } };
  return { ...env, options, factory, app, prepareRack, request: env.request, close };
}
