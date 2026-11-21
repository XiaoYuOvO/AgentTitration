import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import { DeviceStateEvidenceSchema, DeviceStateOperation, DeviceStateRecordSchema } from "../../../contracts/src/device-state-commit.js";
import { DeviceObservationRecordSchema } from "../../../contracts/src/device-observation.js";
import { SendIntentRecordSchema, RegisteredRecordSchema } from "../../../contracts/src/journal-schema.js";
import { ObservationKind, SavedObservationStatus, WriteStatus } from "../../../contracts/src/journal.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { RuntimeInitializationStatus } from "../../../contracts/src/runtime-initialization.js";
import { prepareDeviceStateCommit } from "../../src/application/device/prepare-device-state.js";
import { createDevicePort } from "../../src/infrastructure/device/at1-device-port.js";
import { JournalDevicePolicy } from "../../src/infrastructure/device/journal-device-policy.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import type { RuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import { initializeRuntime } from "../../src/infrastructure/runtime/initialize-runtime.js";
import { recoverRuntimeJournal } from "../../src/infrastructure/runtime/recover-runtime-journal.js";
import { RuntimeDeviceCommands, RuntimeDeviceCode } from "../../src/infrastructure/runtime/runtime-device-commands.js";
import { RuntimeRecoveryStatus } from "../../src/infrastructure/runtime/runtime-recovery-types.js";
import { createSimulatedByteTransport } from "../../src/infrastructure/simulation/simulated-byte-transport.js";
import { DeviceTicketStatus, SynchronizationStatus } from "../../src/ports/device.js";
import type { DeviceEvidence, DevicePort } from "../../src/ports/device.js";
import { FileStatus, RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../src/ports/platform.js";
import type { FileResult, RuntimeLease } from "../../src/ports/platform.js";

const worker_entry = new URL("../../../dist/shared-service/src/infrastructure/platform/file-session-worker.js", import.meta.url);
const pico_entry = new URL("../../../dist/shared-service/src/infrastructure/simulation/simulated-pico-worker.js", import.meta.url);
function value<T>(result: FileResult<T>): T { if (result.status === FileStatus.Fault) throw new Error(result.error.code); return result.value; }
const validateEvidence = createValidator(DeviceStateEvidenceSchema);
const validateIntent = createValidator(SendIntentRecordSchema), validateRegistered = createValidator(RegisteredRecordSchema);
const validateObservation = createValidator(DeviceObservationRecordSchema), validateStateRecord = createValidator(DeviceStateRecordSchema);
describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("恢复后真实文件与模拟Pico的设备状态", () => {
  let root: string, runtime: string, ownership: WindowsRuntimeOwnership, lease: RuntimeLease, files: RuntimeWritableFileSession, port: DevicePort | undefined;
  beforeEach(async () => {
    port = undefined; root = await mkdtemp(join(tmpdir(), "at-device-state-")); runtime = join(root, "runtime");
    expect((await initializeRuntime(runtime, worker_entry)).result.status).toBe(RuntimeInitializationStatus.Initialized);
    ownership = new WindowsRuntimeOwnership();
    const acquired = await ownership.acquire(runtime);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    lease = acquired.lease; files = value(await startRuntimeWritableFileSession({ ownership, lease, worker_entry }));
  }, 60000);
  afterEach(async () => {
    await port?.close();
    expect((await files.shutdown()).status).toBe(FileStatus.Ok);
    expect((await ownership.release(lease)).status).toBe(RuntimeReleaseStatus.Released);
    const target = resolve(root);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("at-device-state-")) throw new Error("测试目录超出预期范围。");
    await rm(target, { recursive: true, force: true });
  }, 30000);
  it("真实阀能力查询发布当前输出支持，液路与库存保留且完整链可重读", async () => {
    const original = await readFile(join(runtime, "journal", "initial.jsonl")), service_instance_id = randomUUID();
    const recovery = await recoverRuntimeJournal(files, { service_instance_id, storage_epoch: 2 });
    if (recovery.status !== RuntimeRecoveryStatus.Ready) throw new Error(JSON.stringify(recovery));
    const { writer, configuration } = recovery, device_id = configuration.config.data.simulation_device_id;
    const inventories = configuration.snapshot.sources.map(source => writer.readInventory(source.source_id));
    const policy = new JournalDevicePolicy({ writer, service_instance_id });
    const device = createDevicePort({ registry: createNativeCommandRegistry(), policy, transport: createSimulatedByteTransport({ worker_entry: pico_entry }) }); port = device;
    expect((await device.synchronize()).status).toBe(SynchronizationStatus.Synchronized);
    const raw = new RuntimeDeviceCommands({ device, policy, writer, device_id, snapshot_refs: { config_hash: configuration.snapshot.content_hash,
      layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } });
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
    const before = writer.readDevice(device_id)!;
    await raw.execute({ operation: NativeOperation.Capabilities, params: { page: 9 } }, true);
    const current = writer.readDevice(device_id)!;
    expect(current.value.capabilities.VALVE).toMatchObject({ knowledge: "known", value: true, basis: "board_reported" });
    expect(current.value.capabilities.VALVE.evidence_ids).toHaveLength(1);
    expect({ ...current.value, device_state_version: before.value.device_state_version, capabilities: before.value.capabilities }).toEqual(before.value);
    expect({ ...current.value.capabilities, VALVE: before.value.capabilities.VALVE }).toEqual(before.value.capabilities);
    expect(current.value.hardware_verified).toBe(false);
    const reader = new PublishedJournalReader(files, 3); expect((await reader.read()).status).toBe("verified_prefix");
    expect(reader.readDevice(device_id)).toEqual(current);
    expect(configuration.snapshot.sources.map(source => reader.readInventory(source.source_id))).toEqual(inventories);
    expect(await readFile(join(runtime, "journal", "initial.jsonl"))).toEqual(original);
    value(await files.close(recovery.handle));
  }, 60000);
  it.each([
    { name: "MXY", command: { operation: NativeOperation.MoveXy, params: { dx: 10, dy: 20, sx: 500, sy: 500, platform_version: 16, timeout_ms: 1 } } as const,
      resources: [DeviceResource.X, DeviceResource.Y] as const, platform: 18 },
    { name: "MZ", command: { operation: NativeOperation.MoveZ, params: { dz: 10, z_version: 8, speed_raw: 500, timeout_ms: 1 } } as const,
      resources: [DeviceResource.Z] as const, platform: null },
  ])("管理XY/Z往返及零步结果显式发布，$name UNKNOWN与停止后未知影响整链可重读", async ({ command, resources, platform }) => {
    const original = await readFile(join(runtime, "journal", "initial.jsonl")), service_instance_id = randomUUID();
    const recovery = await recoverRuntimeJournal(files, { service_instance_id, storage_epoch: 2 });
    if (recovery.status !== RuntimeRecoveryStatus.Ready) throw new Error(JSON.stringify(recovery));
    const { writer, configuration } = recovery, device_id = configuration.config.data.simulation_device_id;
    const before = writer.readDevice(device_id)!, inventory = writer.readInventory(configuration.snapshot.bindings.uv_pump);
    const policy = new JournalDevicePolicy({ writer, service_instance_id });
    const device = createDevicePort({ registry: createNativeCommandRegistry(), policy, transport: createSimulatedByteTransport({ worker_entry: pico_entry }) });
    port = device;
    expect((await device.synchronize()).status).toBe(SynchronizationStatus.Synchronized);
    const raw = new RuntimeDeviceCommands({ device, policy, writer, device_id, snapshot_refs: { config_hash: configuration.snapshot.content_hash,
      layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } });
    const state = (resource: DeviceResource.X | DeviceResource.Y | DeviceResource.Z | DeviceResource.Platform | DeviceResource.System) =>
      raw.execute({ operation: NativeOperation.State, params: { resource } }, true);
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) {
      await raw.execute({ operation: NativeOperation.Reference, params: { resource, position_steps: 0, resource_version: 1 } });
    }
    await state(DeviceResource.System);
    await raw.execute({ operation: NativeOperation.Arm, params: { state_version: device.snapshot().system!.state_version, profile_version: 1 } });
    await state(DeviceResource.System); await state(DeviceResource.Platform);
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) await state(resource);
    await raw.execute({ operation: NativeOperation.MoveXy, params: { dx: 100, dy: -200, sx: 500, sy: 500, platform_version: 4, timeout_ms: 1000 } }, true);
    const moved = writer.readDevice(device_id)!;
    expect(moved.value).toMatchObject({ platform_version: 6, resources: {
      X: { resource_version: null, position: { value: 100 }, board_position: { value: 100 }, stopped: { value: true } },
      Y: { resource_version: null, position: { value: -200 }, board_position: { value: -200 }, stopped: { value: true } } } });
    await raw.execute({ operation: NativeOperation.MoveXy, params: { dx: -100, dy: 200, sx: 500, sy: 500, platform_version: 6, timeout_ms: 1000 } }, true);
    await raw.execute({ operation: NativeOperation.MoveXy, params: { dx: 0, dy: 0, sx: 500, sy: 500, platform_version: 8, timeout_ms: 1000 } }, true);
    await raw.execute({ operation: NativeOperation.MoveZ, params: { dz: 100, z_version: 2, speed_raw: 500, timeout_ms: 1000 } }, true);
    expect(writer.readDevice(device_id)!.value).toMatchObject({ platform_version: null,
      resources: { Z: { resource_version: 4, position: { value: 100 }, board_position: { value: 100 }, stopped: { value: true } } } });
    await state(DeviceResource.Platform); await state(DeviceResource.Z);
    await raw.execute({ operation: NativeOperation.MoveZ, params: { dz: -100, z_version: 4, speed_raw: 500, timeout_ms: 1000 } }, true);
    await raw.execute({ operation: NativeOperation.MoveZ, params: { dz: 0, z_version: 6, speed_raw: 500, timeout_ms: 1000 } }, true);
    await state(DeviceResource.Platform);
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) await state(resource);
    const returned = writer.readDevice(device_id)!;
    expect(returned.value.platform_version).toBe(16);
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) {
      expect(returned.value.resources[resource]).toMatchObject({ resource_version: 8, position: { value: 0 }, board_position: { value: 0 } });
    }
    await expect(raw.execute(command, true)).rejects.toMatchObject({ code: RuntimeDeviceCode.CommandFailed });
    const unknown = writer.readDevice(device_id)!;
    expect(unknown.value).toMatchObject({ platform_version: platform, mode: "FAULT", armed: { value: false } });
    expect(unknown.value.unresolved_effects).toHaveLength(1);
    for (const resource of resources) expect(unknown.value.resources[resource]).toMatchObject({ counter_source: "UNKNOWN",
      reference: { knowledge: "unknown", candidate: { value: "MANUAL" } }, position: { knowledge: "unknown", candidate: { value: 0 } },
      board_position: { knowledge: "unknown", candidate: { value: 0 } }, stopped: { knowledge: "unknown" } });
    expect(unknown.value.liquid_path).toEqual(before.value.liquid_path);
    for (const resource of [DeviceResource.Syringe, DeviceResource.Water, DeviceResource.Uv] as const) expect(unknown.value.resources[resource]).toEqual(before.value.resources[resource]);
    await state(DeviceResource.System);
    await raw.execute({ operation: NativeOperation.Halt, params: { target_id: 0, state_version: device.snapshot().system!.state_version } }, true, DeviceStateOperation.ConfirmPumpStop);
    const final = writer.readDevice(device_id)!;
    expect(final.value.unresolved_effects).toEqual(unknown.value.unresolved_effects);
    expect(final.value.liquid_path).toEqual(before.value.liquid_path);
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) expect(final.value.resources[resource]).toEqual(unknown.value.resources[resource]);
    expect(writer.readInventory(configuration.snapshot.bindings.uv_pump)).toEqual(inventory);
    const reader = new PublishedJournalReader(files, 3), loaded = await reader.read();
    expect(loaded.status).toBe("verified_prefix"); expect(reader.readDevice(device_id)).toEqual(final);
    expect(reader.readInventory(configuration.snapshot.bindings.uv_pump)).toEqual(inventory);
    expect(await readFile(join(runtime, "journal", "initial.jsonl"))).toEqual(original);
    value(await files.close(recovery.handle));
  }, 60000);
  it("平台与三轴查询在XY和Z运动后发布状态，UNKNOWN候选与完整链可重读", async () => {
    const original = await readFile(join(runtime, "journal", "initial.jsonl")), service_instance_id = randomUUID();
    const recovery = await recoverRuntimeJournal(files, { service_instance_id, storage_epoch: 2 });
    if (recovery.status !== RuntimeRecoveryStatus.Ready) throw new Error(JSON.stringify(recovery));
    const { writer, configuration } = recovery, device_id = configuration.config.data.simulation_device_id;
    const before = writer.readDevice(device_id)!, inventory = writer.readInventory(configuration.snapshot.bindings.uv_pump);
    const policy = new JournalDevicePolicy({ writer, service_instance_id });
    const device = createDevicePort({ registry: createNativeCommandRegistry(), policy, transport: createSimulatedByteTransport({ worker_entry: pico_entry }) });
    port = device;
    expect((await device.synchronize()).status).toBe(SynchronizationStatus.Synchronized);
    const raw = new RuntimeDeviceCommands({ device, policy, writer, device_id, snapshot_refs: { config_hash: configuration.snapshot.content_hash,
      layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } });
    const state = (resource: DeviceResource.X | DeviceResource.Y | DeviceResource.Z | DeviceResource.Platform | DeviceResource.System) =>
      raw.execute({ operation: NativeOperation.State, params: { resource } }, true);
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) {
      await raw.execute({ operation: NativeOperation.Reference, params: { resource, position_steps: 0, resource_version: 1 } });
    }
    await state(DeviceResource.System);
    await raw.execute({ operation: NativeOperation.Arm, params: { state_version: device.snapshot().system!.state_version, profile_version: 1 } });
    await state(DeviceResource.System); await state(DeviceResource.Platform);
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) await state(resource);
    for (const page of [0, 1, 2, 3]) await raw.execute({ operation: NativeOperation.Capabilities, params: { page } }, true);
    const ready = writer.readDevice(device_id)!;
    expect(ready.value.platform_version).toBe(4);
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) {
      expect(ready.value.resources[resource]).toMatchObject({ resource_version: 2, reference: { knowledge: "known", value: "MANUAL" },
        position: { knowledge: "known", value: 0 }, board_position: { value: 0 }, stopped: { knowledge: "unknown" } });
    }
    for (const resource of [DeviceResource.Platform, DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) {
      expect(ready.value.capabilities[resource]).toMatchObject({ knowledge: "known", value: true, basis: "board_reported" });
    }
    await raw.execute({ operation: NativeOperation.MoveXy, params: { dx: 100, dy: -200, sx: 500, sy: 500, platform_version: 4, timeout_ms: 1000 } });
    await state(DeviceResource.Platform);
    const moved = writer.readDevice(device_id)!;
    expect(moved.value).toMatchObject({ platform_version: 6, resources: { X: { resource_version: null, position: { value: 100 },
      board_position: { knowledge: "unknown", candidate: { value: 0 } } }, Y: { position: { value: -200 } }, Z: { position: { value: 0 } } } });
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) await state(resource);
    const positioned = writer.readDevice(device_id)!;
    expect(positioned.value.resources.X).toMatchObject({ resource_version: 4, board_position: { knowledge: "known", value: 100 } });
    expect(positioned.value.resources.Y).toMatchObject({ resource_version: 4, board_position: { knowledge: "known", value: -200 } });
    await raw.execute({ operation: NativeOperation.MoveZ, params: { dz: 100, z_version: 2, speed_raw: 500, timeout_ms: 1000 } });
    await state(DeviceResource.Platform); await state(DeviceResource.Z);
    const lowered = writer.readDevice(device_id)!;
    expect(lowered.value).toMatchObject({ platform_version: 8, resources: { Z: { resource_version: 4, position: { value: 100 }, board_position: { value: 100 } } } });
    await raw.execute({ operation: NativeOperation.MoveZ, params: { dz: -100, z_version: 4, speed_raw: 500, timeout_ms: 1000 } });
    await state(DeviceResource.Platform);
    await expect(raw.execute({ operation: NativeOperation.MoveXy, params: { dx: 10, dy: 20, sx: 500, sy: 500, platform_version: 10, timeout_ms: 1 } }))
      .rejects.toMatchObject({ code: RuntimeDeviceCode.CommandFailed });
    await state(DeviceResource.System); await state(DeviceResource.Platform);
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) await state(resource);
    const final = writer.readDevice(device_id)!;
    expect(final.value).toMatchObject({ platform_version: 12, mode: "FAULT", armed: { value: false }, hardware_verified: false });
    for (const [resource, position] of [[DeviceResource.X, 100], [DeviceResource.Y, -200]] as const) {
      expect(final.value.resources[resource]).toMatchObject({ resource_version: 6, reference: { knowledge: "unknown", candidate: { value: "MANUAL" } },
        position: { knowledge: "unknown", candidate: { value: position } }, board_position: { knowledge: "unknown", candidate: { value: position } },
        stopped: { knowledge: "unknown" } });
    }
    expect(final.value.resources.Z).toMatchObject({ resource_version: 6, reference: { value: "MANUAL" }, position: { knowledge: "known", value: 0 },
      board_position: { knowledge: "known", value: 0 }, stopped: { knowledge: "unknown" } });
    for (const resource of [DeviceResource.Syringe, DeviceResource.Water, DeviceResource.Uv] as const) expect(final.value.resources[resource]).toEqual(before.value.resources[resource]);
    expect(final.value.liquid_path).toEqual(before.value.liquid_path); expect(final.value.unresolved_effects).toEqual(before.value.unresolved_effects);
    expect(writer.readInventory(configuration.snapshot.bindings.uv_pump)).toEqual(inventory);
    const reader = new PublishedJournalReader(files, 3), loaded = await reader.read();
    expect(loaded.status).toBe("verified_prefix"); expect(reader.readDevice(device_id)).toEqual(final);
    expect(reader.readInventory(configuration.snapshot.bindings.uv_pump)).toEqual(inventory);
    expect(await readFile(join(runtime, "journal", "initial.jsonl"))).toEqual(original);
    value(await files.close(recovery.handle));
  }, 60000);
  it("XY往返、零步及UNKNOWN保存完整双X计量与平台查询", async () => {
    const original = await readFile(join(runtime, "journal", "initial.jsonl")), service_instance_id = randomUUID();
    const recovery = await recoverRuntimeJournal(files, { service_instance_id, storage_epoch: 2 });
    if (recovery.status !== RuntimeRecoveryStatus.Ready) throw new Error(JSON.stringify(recovery));
    const { writer, configuration } = recovery, device_id = configuration.config.data.simulation_device_id;
    const before = writer.readDevice(device_id)!, inventory = writer.readInventory(configuration.snapshot.bindings.uv_pump);
    const policy = new JournalDevicePolicy({ writer, service_instance_id });
    const device = createDevicePort({ registry: createNativeCommandRegistry(), policy, transport: createSimulatedByteTransport({ worker_entry: pico_entry }) });
    port = device;
    const synchronized = await device.synchronize();
    if (synchronized.status !== SynchronizationStatus.Synchronized) throw new Error("Device synchronization failed.");
    const raw = new RuntimeDeviceCommands({ device, policy, writer, device_id, snapshot_refs: { config_hash: configuration.snapshot.content_hash,
      layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } });
    const state = () => raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Platform } });
    await state();
    for (const page of [0, 1, 2]) await raw.execute({ operation: NativeOperation.Capabilities, params: { page } });
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) {
      await raw.execute({ operation: NativeOperation.Reference, params: { resource, position_steps: 0, resource_version: 1 } });
    }
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    await raw.execute({ operation: NativeOperation.Arm, params: { state_version: device.snapshot().system!.state_version, profile_version: 1 } });
    await state();
    const move = (dx: number, dy: number, platform_version: number, timeout_ms = 1000): NativeCommandDescription => ({ operation: NativeOperation.MoveXy,
      params: { dx, dy, sx: 500, sy: 500, platform_version, timeout_ms } });
    await raw.execute(move(100, -200, 4)); await state();
    await raw.execute(move(-100, 200, 6)); await raw.execute(move(0, 0, 8)); await state();
    await expect(raw.execute(move(10, 20, 10, 1))).rejects.toMatchObject({ code: RuntimeDeviceCode.CommandFailed });
    await state();
    expect(writer.readDevice(device_id)).toEqual(before);
    expect(writer.readInventory(configuration.snapshot.bindings.uv_pump)).toEqual(inventory);
    const reader = new PublishedJournalReader(files, 3), loaded = await reader.read();
    expect(loaded.status).toBe("verified_prefix");
    if (!loaded.publication) throw new Error("Publication unavailable.");
    const records = (await readFile(join(runtime, loaded.publication.generation.active_segment.path), "utf8")).trim().split("\n").map(line => JSON.parse(line) as unknown);
    const intents = records.flatMap(record => { const checked = validateIntent(record); return checked.valid ? [checked.value] : []; });
    const registrations = records.flatMap(record => { const checked = validateRegistered(record); return checked.valid ? [checked.value] : []; });
    const facts = records.flatMap(record => { const checked = validateObservation(record); return checked.valid ? [checked.value] : []; });
    const moves = intents.filter(record => record.payload.command.operation === NativeOperation.MoveXy);
    expect(moves).toHaveLength(4);
    for (const intent of moves) {
      const command = intent.payload.command;
      if (command.operation !== NativeOperation.MoveXy) throw new Error("MXY intent unavailable.");
      const identity = { operation_id: intent.payload.operation_id, originating_service_instance_id: service_instance_id,
        originating_communication_generation: synchronized.communication_generation,
        observed_communication_generation: synchronized.communication_generation, pico_request_id: intent.payload.pico_request_id };
      const registration = registrations.filter(record => record.payload.operation_id === intent.payload.operation_id);
      const terminal = facts.filter(record => record.payload.operation_id === intent.payload.operation_id && record.payload.observation.kind === ObservationKind.Terminal);
      expect(registration).toHaveLength(1); expect(terminal).toHaveLength(1);
      expect(registration[0]!.payload).toMatchObject(identity); expect(terminal[0]!.payload).toMatchObject(identity);
      expect(intent.record_seq).toBeLessThan(registration[0]!.record_seq); expect(registration[0]!.record_seq).toBeLessThan(terminal[0]!.record_seq);
      const { dx, dy } = command.params, unknown = command.params.timeout_ms === 1;
      expect(terminal[0]!.payload.observation).toEqual({ kind: ObservationKind.Terminal, result: { operation: NativeOperation.MoveXy,
        result_code: unknown ? "UNKNOWN" : "OK", reason: unknown ? "OPERATION_TIMEOUT" : "NONE", effect: unknown ? "U" : dx === 0 && dy === 0 ? "N" : "F",
        basis: unknown ? "UNKNOWN" : "SW", payload: { platform_version: command.params.platform_version + 2,
          dx_requested: dx, dy_requested: dy, dx_sent: dx, dy_sent: dy,
          xl_board_delta: unknown ? null : dx, xr_board_delta: unknown ? null : dx, y_board_delta: unknown ? null : dy } } });
    }
    const queries = intents.filter(record => record.payload.command.operation === NativeOperation.State && record.payload.command.params.resource === DeviceResource.Platform);
    const platforms = queries.map(intent => {
      const saved = facts.filter(record => record.payload.operation_id === intent.payload.operation_id && record.payload.observation.kind === ObservationKind.Terminal);
      expect(saved).toHaveLength(1); expect(saved[0]!.record_seq).toBeGreaterThan(intent.record_seq);
      const observation = saved[0]!.payload.observation;
      if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.State
        || observation.result.result_code !== TerminalCode.Ok || !("platform_version" in observation.result.payload)) throw new Error("Platform query unavailable.");
      return observation.result.payload;
    });
    expect(platforms).toMatchObject([
      { platform_version: 1, x_ref: "NONE", x_est: null, y_ref: "NONE", y_est: null, z_ref: "NONE", z_est: null, z_safe: false },
      { platform_version: 4, x_ref: "MANUAL", x_est: 0, y_ref: "MANUAL", y_est: 0, z_ref: "MANUAL", z_est: 0, z_safe: true },
      { platform_version: 6, x_est: 100, y_est: -200, z_est: 0, z_safe: true },
      { platform_version: 10, x_est: 0, y_est: 0, z_est: 0, z_safe: true },
      { platform_version: 12, x_ref: "UNKNOWN", x_est: null, y_ref: "UNKNOWN", y_est: null, z_ref: "MANUAL", z_est: 0, z_safe: true },
    ]);
    expect(reader.readDevice(device_id)).toEqual(before);
    expect(reader.readInventory(configuration.snapshot.bindings.uv_pump)).toEqual(inventory);
    expect(await readFile(join(runtime, "journal", "initial.jsonl"))).toEqual(original);
    value(await files.close(recovery.handle));
  }, 60000);
  it("rack_state_projection", async () => {
    const original = await readFile(join(runtime, "journal", "initial.jsonl")), service_instance_id = randomUUID();
    const recovery = await recoverRuntimeJournal(files, { service_instance_id, storage_epoch: 2 });
    if (recovery.status !== RuntimeRecoveryStatus.Ready) throw new Error(JSON.stringify(recovery));
    const { writer, configuration } = recovery, device_id = configuration.config.data.simulation_device_id;
    const before = writer.readDevice(device_id)!, inventory = writer.readInventory(configuration.snapshot.bindings.uv_pump);
    const policy = new JournalDevicePolicy({ writer, service_instance_id });
    const device = createDevicePort({ registry: createNativeCommandRegistry(), policy, transport: createSimulatedByteTransport({ worker_entry: pico_entry }) });
    port = device;
    expect((await device.synchronize()).status).toBe(SynchronizationStatus.Synchronized);
    const raw = new RuntimeDeviceCommands({ device, policy, writer, device_id, snapshot_refs: { config_hash: configuration.snapshot.content_hash,
      layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } });
    const state = (resource: DeviceResource.System | DeviceResource.Rack) => raw.execute({ operation: NativeOperation.State, params: { resource } }, true);
    const move = (delta_steps: number, rack_version: number, timeout_ms = 1000) => raw.execute({ operation: NativeOperation.RackMove,
      params: { delta_steps, rack_version, speed_raw: 4000, timeout_ms } }, true);
    await state(DeviceResource.System);
    await raw.execute({ operation: NativeOperation.Capabilities, params: { page: 8 } }, true);
    await raw.execute({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Rack, position_steps: 0, resource_version: 1 } });
    await state(DeviceResource.Rack);
    expect(writer.readDevice(device_id)!.value.resources.RACK).toMatchObject({ resource_version: 2, reference: { value: "MANUAL" },
      position: { value: 0 }, stopped: { knowledge: "unknown" } });
    expect(writer.readDevice(device_id)!.value.capabilities.RACK).toMatchObject({ knowledge: "known", value: true });
    await state(DeviceResource.System);
    await raw.execute({ operation: NativeOperation.Arm, params: { state_version: device.snapshot().system!.state_version, profile_version: 1 } });
    await state(DeviceResource.System); await move(0, 2); await state(DeviceResource.Rack);
    const ready = writer.readDevice(device_id)!;
    expect(ready.value.resources.RACK).toMatchObject({ resource_version: 4, stopped: { knowledge: "known", value: true, basis: "command_derived" } });
    await move(100, 4); expect(writer.readDevice(device_id)!.value.resources.RACK.position.value).toBe(100);
    await move(-100, 6); await state(DeviceResource.Rack);
    expect(writer.readDevice(device_id)!.value.resources.RACK).toMatchObject({ resource_version: 8, position: { value: 0 },
      board_position: { value: 0 }, stopped: { value: true } });
    await expect(move(10, 8, 1)).rejects.toMatchObject({ code: RuntimeDeviceCode.CommandFailed });
    const unknown = writer.readDevice(device_id)!;
    expect(unknown.value).toMatchObject({ mode: "FAULT", armed: { value: false }, resources: { RACK: { resource_version: 10, counter_source: "UNKNOWN",
      reference: { knowledge: "unknown", candidate: { value: "MANUAL" } }, position: { knowledge: "unknown", candidate: { value: 0 } },
      board_position: { knowledge: "unknown", candidate: { value: 0 } }, stopped: { knowledge: "unknown", candidate: { value: true } } } } });
    expect(unknown.value.unresolved_effects).toHaveLength(1);
    await state(DeviceResource.Rack); const final = writer.readDevice(device_id)!;
    expect(final.value.unresolved_effects).toEqual(unknown.value.unresolved_effects);
    expect(final.value.platform_version).toBe(before.value.platform_version);
    expect({ ...final.value.resources, RACK: before.value.resources.RACK }).toEqual(before.value.resources);
    expect(final.value.liquid_path).toEqual(before.value.liquid_path); expect(final.value.capabilities).toEqual(ready.value.capabilities);
    expect(writer.readInventory(configuration.snapshot.bindings.uv_pump)).toEqual(inventory);
    const reader = new PublishedJournalReader(files, 3), loaded = await reader.read();
    expect(loaded.status).toBe("verified_prefix"); expect(reader.readDevice(device_id)).toEqual(final);
    expect(reader.readInventory(configuration.snapshot.bindings.uv_pump)).toEqual(inventory);
    expect(await readFile(join(runtime, "journal", "initial.jsonl"))).toEqual(original);
    value(await files.close(recovery.handle));
  }, 60000);
  it.each([
    { resource: DeviceResource.Z, operation: NativeOperation.MoveZ, page: 3,
      move: (dz: number, z_version: number, timeout_ms = 1000): NativeCommandDescription => ({ operation: NativeOperation.MoveZ, params: { dz, z_version, speed_raw: 500, timeout_ms } }) },
    { resource: DeviceResource.Rack, operation: NativeOperation.RackMove, page: 8,
      move: (delta_steps: number, rack_version: number, timeout_ms = 1000): NativeCommandDescription => ({ operation: NativeOperation.RackMove, params: { delta_steps, rack_version, speed_raw: 500, timeout_ms } }) },
  ] as const)("native_position_facts $resource", async ({ resource, operation, page, move }) => {
    const original = await readFile(join(runtime, "journal", "initial.jsonl")), service_instance_id = randomUUID();
    const recovery = await recoverRuntimeJournal(files, { service_instance_id, storage_epoch: 2 });
    if (recovery.status !== RuntimeRecoveryStatus.Ready) throw new Error(JSON.stringify(recovery));
    const { writer, configuration } = recovery, device_id = configuration.config.data.simulation_device_id;
    const before = writer.readDevice(device_id)!, inventory = writer.readInventory(configuration.snapshot.bindings.uv_pump);
    const policy = new JournalDevicePolicy({ writer, service_instance_id });
    const device = createDevicePort({ registry: createNativeCommandRegistry(), policy, transport: createSimulatedByteTransport({ worker_entry: pico_entry }) });
    port = device;
    const synchronized = await device.synchronize();
    if (synchronized.status !== SynchronizationStatus.Synchronized) throw new Error("Device synchronization failed.");
    const raw = new RuntimeDeviceCommands({ device, policy, writer, device_id, snapshot_refs: { config_hash: configuration.snapshot.content_hash,
      layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } });
    await raw.execute({ operation: NativeOperation.Capabilities, params: { page } });
    const state = () => raw.execute({ operation: NativeOperation.State, params: { resource } });
    await state();
    await raw.execute({ operation: NativeOperation.Reference, params: { resource, position_steps: 0, resource_version: 1 } });
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    await raw.execute({ operation: NativeOperation.Arm, params: { state_version: device.snapshot().system!.state_version, profile_version: 1 } });
    await raw.execute(move(100, 2)); await state();
    await raw.execute(move(-100, 4)); await raw.execute(move(0, 6)); await state();
    await expect(raw.execute(move(10, 8, 1))).rejects.toMatchObject({ code: RuntimeDeviceCode.CommandFailed });
    await state();
    expect(writer.readDevice(device_id)).toEqual(before);
    expect(writer.readInventory(configuration.snapshot.bindings.uv_pump)).toEqual(inventory);
    const reader = new PublishedJournalReader(files, 3), loaded = await reader.read();
    expect(loaded.status).toBe("verified_prefix");
    if (!loaded.publication) throw new Error("Publication unavailable.");
    const records = (await readFile(join(runtime, loaded.publication.generation.active_segment.path), "utf8")).trim().split("\n").map(line => JSON.parse(line) as unknown);
    const intents = records.flatMap(record => { const checked = validateIntent(record); return checked.valid ? [checked.value] : []; });
    const registrations = records.flatMap(record => { const checked = validateRegistered(record); return checked.valid ? [checked.value] : []; });
    const facts = records.flatMap(record => { const checked = validateObservation(record); return checked.valid ? [checked.value] : []; });
    const moves = intents.filter(record => record.payload.command.operation === operation);
    expect(moves).toHaveLength(4);
    for (const intent of moves) {
      const command = intent.payload.command;
      if (command.operation !== NativeOperation.MoveZ && command.operation !== NativeOperation.RackMove) throw new Error("Single-axis intent unavailable.");
      const identity = { operation_id: intent.payload.operation_id, originating_service_instance_id: service_instance_id,
        originating_communication_generation: synchronized.communication_generation,
        observed_communication_generation: intent.payload.communication_generation, pico_request_id: intent.payload.pico_request_id };
      const registration = registrations.filter(record => record.payload.operation_id === intent.payload.operation_id);
      const terminal = facts.filter(record => record.payload.operation_id === intent.payload.operation_id && record.payload.observation.kind === ObservationKind.Terminal);
      expect(registration).toHaveLength(1); expect(terminal).toHaveLength(1);
      expect(registration[0]!.payload).toMatchObject(identity); expect(terminal[0]!.payload).toMatchObject(identity);
      expect(intent.record_seq).toBeLessThan(registration[0]!.record_seq); expect(registration[0]!.record_seq).toBeLessThan(terminal[0]!.record_seq);
      const unknown = command.params.timeout_ms === 1;
      const { delta, version } = "dz" in command.params ? { delta: command.params.dz, version: command.params.z_version }
        : { delta: command.params.delta_steps, version: command.params.rack_version };
      expect(terminal[0]!.payload.observation).toEqual({ kind: ObservationKind.Terminal, result: { operation,
        result_code: unknown ? "UNKNOWN" : "OK", reason: unknown ? "OPERATION_TIMEOUT" : "NONE", effect: unknown ? "U" : delta === 0 ? "N" : "F",
        basis: unknown ? "UNKNOWN" : "SW", payload: { resource_version: version + 2,
          requested_steps: delta, sent_steps: delta, board_delta: unknown ? null : delta } } });
    }
    const states = facts.flatMap(record => { const observation = record.payload.observation;
      return observation.kind === ObservationKind.ResourceState && observation.resource === resource ? [observation.state] : []; });
    expect(states).toMatchObject([
      { resource_version: 1, ref_kind: "NONE", estimated_steps: null, board_steps: 0, busy: false },
      { resource_version: 4, ref_kind: "MANUAL", estimated_steps: 100, board_steps: 100, busy: false },
      { resource_version: 8, ref_kind: "MANUAL", estimated_steps: 0, board_steps: 0, busy: false },
      { resource_version: 10, ref_kind: "UNKNOWN", estimated_steps: null, board_steps: null, busy: false },
    ]);
    expect(facts.some(record => record.payload.observation.kind === ObservationKind.Terminal
      && record.payload.observation.result.operation === NativeOperation.Capabilities && record.payload.observation.result.result_code === TerminalCode.Ok
      && record.payload.observation.result.payload.resource === resource
      && record.payload.observation.result.payload.verified)).toBe(true);
    expect(reader.readDevice(device_id)).toEqual(before);
    expect(reader.readInventory(configuration.snapshot.bindings.uv_pump)).toEqual(inventory);
    expect(await readFile(join(runtime, "journal", "initial.jsonl"))).toEqual(original);
    value(await files.close(recovery.handle));
  }, 60000);
  it("管理针筒往返、零步及UNKNOWN显式投影后可整链重读", async () => {
    const original = await readFile(join(runtime, "journal", "initial.jsonl")), service_instance_id = randomUUID();
    const recovery = await recoverRuntimeJournal(files, { service_instance_id, storage_epoch: 2 });
    if (recovery.status !== RuntimeRecoveryStatus.Ready) throw new Error(JSON.stringify(recovery));
    const { writer, configuration } = recovery, device_id = configuration.config.data.simulation_device_id;
    const policy = new JournalDevicePolicy({ writer, service_instance_id });
    const device = createDevicePort({ registry: createNativeCommandRegistry(), policy, transport: createSimulatedByteTransport({ worker_entry: pico_entry }) });
    port = device;
    expect((await device.synchronize()).status).toBe(SynchronizationStatus.Synchronized);
    const raw = new RuntimeDeviceCommands({ device, policy, writer, device_id, snapshot_refs: { config_hash: configuration.snapshot.content_hash,
      layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } });
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
    await raw.execute({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Syringe, position_steps: 0, resource_version: 1 } });
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Syringe } }, true);
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
    await raw.execute({ operation: NativeOperation.Arm, params: { state_version: writer.readDevice(device_id)!.value.protocol_state_version!, profile_version: 1 } });
    await raw.execute({ operation: NativeOperation.Valve, params: { pulse_width_us: 1500, settle_ms: 5, valve_version: 1 } }, true);
    const before = writer.readDevice(device_id)!, inventory = writer.readInventory(configuration.snapshot.sources[0]!.source_id);
    const move = (delta_steps: number, pump_version: number, timeout_ms = 1000): NativeCommandDescription => ({ operation: NativeOperation.PumpMove,
      params: { pump: DeviceResource.Syringe, delta_steps, speed_raw: 500, timeout_ms, pump_version, valve_version: 3 } });
    await raw.execute(move(100, 2), true);
    const advanced = writer.readDevice(device_id)!;
    expect(advanced.value.resources.SYRINGE).toMatchObject({ resource_version: 4, position: { value: 100, basis: "command_derived" },
      board_position: { value: 100 }, stopped: { value: true } });
    expect(advanced.value.liquid_path).toMatchObject({ knowledge: "unknown", skip_basis: null, invalidated_by: { reason: "external_operation" } });
    expect(advanced.value.liquid_path.version).toBe(before.value.liquid_path.version + 1);
    await raw.execute(move(-100, 4), true);
    const returned = writer.readDevice(device_id)!;
    expect(returned.value.resources.SYRINGE.position).toMatchObject({ value: 0 });
    expect(returned.value.liquid_path.syringe_contents).toMatchObject({ knowledge: "unknown", value: null });
    await raw.execute(move(0, 6), true);
    expect(writer.readDevice(device_id)!.value.liquid_path).toEqual(returned.value.liquid_path);
    await expect(raw.execute(move(10, 8, 1), true)).rejects.toMatchObject({ code: RuntimeDeviceCode.CommandFailed });
    const unknown = writer.readDevice(device_id)!;
    expect(unknown.value.resources.SYRINGE).toMatchObject({ resource_version: 10, position: { knowledge: "unknown", candidate: { value: 0 } },
      reference: { knowledge: "unknown", candidate: { value: "MANUAL" } }, stopped: { knowledge: "unknown" } });
    expect(unknown.value).toMatchObject({ mode: "FAULT", armed: { value: false } });
    expect(unknown.value.unresolved_effects).toHaveLength(1);
    expect(unknown.value.liquid_path).toMatchObject({ knowledge: "unknown", invalidated_by: { reason: "operation_unknown" } });
    expect(writer.readInventory(configuration.snapshot.sources[0]!.source_id)).toEqual(inventory);
    const reader = new PublishedJournalReader(files, 3), loaded = await reader.read();
    expect(loaded.status).toBe("verified_prefix");
    expect(reader.readDevice(device_id)).toEqual(unknown);
    expect(reader.readInventory(configuration.snapshot.sources[0]!.source_id)).toEqual(inventory);
    expect(await readFile(join(runtime, "journal", "initial.jsonl"))).toEqual(original);
    value(await files.close(recovery.handle));
  }, 120000);
  it("恢复后建立UV停止依据，阀与针筒事实刷盘后整链重读相同", async () => {
    const original = await readFile(join(runtime, "journal", "initial.jsonl")), service_instance_id = randomUUID();
    const recovery = await recoverRuntimeJournal(files, { service_instance_id, storage_epoch: 2 });
    if (recovery.status !== RuntimeRecoveryStatus.Ready) throw new Error(JSON.stringify(recovery));
    const { writer, configuration } = recovery, device_id = configuration.config.data.simulation_device_id;
    const before = writer.readDevice(device_id)!, policy = new JournalDevicePolicy({ writer, service_instance_id }), observations: DeviceEvidence[] = [];
    const device = createDevicePort({ registry: createNativeCommandRegistry(), policy,
      transport: createSimulatedByteTransport({ worker_entry: pico_entry }) });
    port = device; device.observe(item => { observations.push(item); });
    const synchronized = await device.synchronize();
    if (synchronized.status !== SynchronizationStatus.Synchronized) throw new Error(synchronized.code);
    const commands: readonly (() => NativeCommandDescription)[] = [() => ({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }),
      () => ({ operation: NativeOperation.State, params: { resource: DeviceResource.Uv } }), () => ({ operation: NativeOperation.Capabilities, params: { page: 6 } }),
      () => ({ operation: NativeOperation.Halt, params: { target_id: 0, state_version: writer.readDevice(device_id)!.value.protocol_state_version! } }),
      () => ({ operation: NativeOperation.Recover, params: { state_version: writer.readDevice(device_id)!.value.protocol_state_version!, profile_version: 1 } }),
      () => ({ operation: NativeOperation.State, params: { resource: DeviceResource.System } })];
    for (const createCommand of commands) {
      const command = createCommand();
      const operation_id = randomUUID(), correlation = { operation_id };
      const ticket = device.submit({ operation_id, unit_id: null, command,
        correlation, resources: [], member_effects: [], reservation_commit_ids: [], target_operation_id: null,
        snapshot_refs: { config_hash: configuration.snapshot.content_hash, layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } });
      const registered = await ticket.registered;
      if (registered.status !== DeviceTicketStatus.Registered) throw new Error("State query was not registered.");
      expect((await policy.recordRegistered(registered, correlation)).status).toBe(WriteStatus.Durable);
      expect((await ticket.terminal).status).toBe(DeviceTicketStatus.Terminal);
      let applied = false;
      for (const observed of observations.filter(item => item.operation_id === operation_id)) {
        const saved = await policy.recordObservation(observed, correlation);
        if (saved.status !== SavedObservationStatus.Saved) throw new Error("State observation was not durable.");
        if (observed.observation.kind !== ObservationKind.SystemState && observed.observation.kind !== ObservationKind.ResourceState
          && !(observed.observation.kind === ObservationKind.Terminal
             && [NativeOperation.Capabilities, NativeOperation.Halt].includes(observed.observation.result.operation))) continue;
        const { event_id, ...fact } = saved.fact, evidence = validateEvidence({ event_id, fact });
        if (!evidence.valid) throw new Error("Invalid current state evidence.");
        expect((await writer.commit(prepareDeviceStateCommit({ device: writer.readDevice(device_id)!, evidence: evidence.value, commit_id: randomUUID() }))).status)
          .toBe(WriteStatus.Durable);
        applied = true;
      }
      expect(applied).toBe(command.operation !== NativeOperation.Recover);
    }
    const current = writer.readDevice(device_id)!;
    expect(current.version).toBe(before.version + 5);
    expect(current.value.mode).toBe("UNARMED");
    expect(current.value.communication_generation).toBe(synchronized.communication_generation);
    expect(current.value.armed).toMatchObject({ knowledge: "known", value: false, basis: "board_reported" });
    expect(current.value.resources.UV.reference).toMatchObject({ knowledge: "known", value: "NONE" });
    expect(current.value.resources.UV.stopped).toMatchObject({ knowledge: "known", value: true, basis: "board_reported" });
    expect(current.value.capabilities.UV).toMatchObject({ knowledge: "known", value: true, basis: "board_reported" });
    expect({ ...current.value.capabilities, UV: before.value.capabilities.UV }).toEqual(before.value.capabilities);
    expect(current.value.liquid_path).toEqual(before.value.liquid_path);
    const raw = new RuntimeDeviceCommands({ device, policy, writer, device_id,
      snapshot_refs: { config_hash: configuration.snapshot.content_hash, layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } });
    await raw.execute({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Syringe, position_steps: 0, resource_version: 1 } });
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    await raw.execute({ operation: NativeOperation.Capabilities, params: { page: 4 } });
    await raw.execute({ operation: NativeOperation.Arm, params: { state_version: device.snapshot().system!.state_version, profile_version: 1 } });
    await raw.execute({ operation: NativeOperation.Valve, params: { pulse_width_us: 500, settle_ms: 5, valve_version: 1 } });
    await raw.execute({ operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: 100, speed_raw: 500,
      pump_version: 2, valve_version: 3, timeout_ms: 1000 } });
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Syringe } });
    await raw.execute({ operation: NativeOperation.Valve, params: { pulse_width_us: 1500, settle_ms: 5, valve_version: 3 } });
    await raw.execute({ operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: -100, speed_raw: 500,
      pump_version: 4, valve_version: 5, timeout_ms: 1000 } });
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Syringe } });
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Valve } });
    expect(writer.readDevice(device_id)).toEqual(current);
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Syringe } }, true);
    await raw.execute({ operation: NativeOperation.Capabilities, params: { page: 4 } }, true);
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Water } }, true);
    await raw.execute({ operation: NativeOperation.Capabilities, params: { page: 5 } }, true);
    const pumps = writer.readDevice(device_id)!;
    expect(pumps.value.resources.SYRINGE).toMatchObject({ resource_version: 6, reference: { value: "MANUAL" },
      position: { knowledge: "known", value: 0, basis: "command_derived" }, stopped: { knowledge: "unknown" } });
    expect(pumps.value.resources.WATER).toMatchObject({ resource_version: 1, reference: { value: "NONE" }, stopped: { knowledge: "unknown" } });
    expect(pumps.value.capabilities.SYRINGE).toMatchObject({ knowledge: "known", value: true });
    expect(pumps.value.capabilities.WATER).toMatchObject({ knowledge: "known", value: true });
    expect(pumps.value.liquid_path).toEqual(current.value.liquid_path);
    expect(pumps.value.resources.UV).toEqual(current.value.resources.UV);
    await raw.execute({ operation: NativeOperation.Valve, params: { pulse_width_us: 1500, settle_ms: 5, valve_version: 5 } }, true);
    const projected = writer.readDevice(device_id)!;
    expect(projected.value.liquid_path).toMatchObject({ version: current.value.liquid_path.version + 1, knowledge: "unknown",
      valve: { valve_version: 7, output_us: { knowledge: "known", value: 1500, basis: "command_derived" } }, skip_basis: null });
    expect(projected.value.liquid_path.syringe_contents).toEqual(current.value.liquid_path.syringe_contents);
    expect({ ...projected.value, device_state_version: pumps.value.device_state_version, liquid_path: pumps.value.liquid_path }).toEqual(pumps.value);
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
    await raw.execute({ operation: NativeOperation.Halt, params: { target_id: 0, state_version: writer.readDevice(device_id)!.value.protocol_state_version! } },
      true, DeviceStateOperation.ConfirmPumpStop);
    const stopped = writer.readDevice(device_id)!;
    for (const resource of [DeviceResource.Syringe, DeviceResource.Water, DeviceResource.Uv] as const) {
      expect(stopped.value.resources[resource].stopped).toMatchObject({ knowledge: "known", value: true, basis: "board_reported" });
      expect({ ...stopped.value.resources[resource], stopped: projected.value.resources[resource].stopped }).toEqual(projected.value.resources[resource]);
    }
    expect(stopped.value.liquid_path).toEqual(projected.value.liquid_path);
    await raw.execute({ operation: NativeOperation.Recover, params: { state_version: stopped.value.protocol_state_version!, profile_version: 1 } });
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
    const final = writer.readDevice(device_id)!; expect(final.value.mode).toBe("UNARMED");
    await raw.execute({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Syringe, position_steps: 200000, resource_version: 6 } });
    await raw.execute({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Water, position_steps: 0, resource_version: 1 } });
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    await raw.execute({ operation: NativeOperation.Arm, params: { state_version: device.snapshot().system!.state_version, profile_version: 1 } });
    await raw.execute({ operation: NativeOperation.Parallel, params: { count: 2, members: [
      { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: -200000, speed_raw: 1080, pump_version: 7, valve_version: 7, timeout_ms: 1000 } },
      { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Water, delta_steps: 100000, speed_raw: 1080, pump_version: 2, valve_version: 0, timeout_ms: 1000 } },
    ] } });
    expect(writer.readDevice(device_id)).toEqual(final);
    await expect(raw.execute({ operation: NativeOperation.Parallel, params: { count: 2, members: [
      { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: 10, speed_raw: 1080, pump_version: 9, valve_version: 7, timeout_ms: 1 } },
      { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Water, delta_steps: 10, speed_raw: 1080, pump_version: 4, valve_version: 0, timeout_ms: 1000 } },
    ] } })).rejects.toMatchObject({ code: RuntimeDeviceCode.CommandFailed });
    expect(writer.readDevice(device_id)).toEqual(final);
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Syringe } }, true);
    await raw.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.Water } }, true);
    const afterFault = writer.readDevice(device_id)!;
    expect(afterFault.value.mode).toBe("FAULT"); expect(afterFault.value.armed.value).toBe(false);
    for (const resource of [DeviceResource.Syringe, DeviceResource.Water] as const) {
      expect(afterFault.value.resources[resource]).toMatchObject({ reference: { knowledge: "unknown" }, position: { knowledge: "unknown" },
        board_position: { knowledge: "unknown" }, stopped: { knowledge: "unknown", candidate: { value: true } } });
    }
    expect(afterFault.value.liquid_path).toEqual(final.value.liquid_path);
    const reader = new PublishedJournalReader(files, 3), loaded = await reader.read();
    expect(loaded.status).toBe("verified_prefix");
    if (!loaded.publication) throw new Error("Publication unavailable.");
    const records = (await readFile(join(runtime, loaded.publication.generation.active_segment.path), "utf8")).split("\n");
    const lines = records.filter(line => line.includes('"event_type":"device_observation"'));
    const parsed = records.filter(Boolean).map(line => JSON.parse(line) as unknown);
    const intents = parsed.flatMap(record => { const checked = validateIntent(record); return checked.valid ? [checked.value] : []; });
    const registered = parsed.flatMap(record => { const checked = validateRegistered(record); return checked.valid ? [checked.value] : []; });
    const observed = parsed.flatMap(record => { const checked = validateObservation(record); return checked.valid ? [checked.value] : []; });
    function linkedFacts(intent: typeof intents[number]) {
      const identity = { operation_id: intent.payload.operation_id, originating_service_instance_id: service_instance_id,
        originating_communication_generation: intent.payload.communication_generation,
        observed_communication_generation: intent.payload.communication_generation, pico_request_id: intent.payload.pico_request_id };
      const receipts = registered.filter(record => record.payload.operation_id === intent.payload.operation_id);
      expect(receipts).toHaveLength(1); expect(receipts[0]!.payload).toMatchObject(identity);
      expect(receipts[0]!.record_seq).toBeGreaterThan(intent.record_seq);
      const facts = observed.filter(record => record.payload.operation_id === intent.payload.operation_id);
      expect(facts.length).toBeGreaterThan(0);
      for (const fact of facts) {
        expect(fact.service_instance_id).toBe(service_instance_id); expect(fact.payload).toMatchObject(identity);
        expect(fact.correlation).toMatchObject({ operation_id: identity.operation_id,
          communication_generation: identity.originating_communication_generation, pico_request_id: identity.pico_request_id });
        expect(fact.record_seq).toBeGreaterThan(receipts[0]!.record_seq);
      }
      return facts;
    }
    const groups = intents.filter(record => record.payload.command.operation === NativeOperation.Parallel);
    expect(groups).toHaveLength(2);
    const groupFacts = linkedFacts(groups[0]!), members = groupFacts.filter(record => record.payload.observation.kind === ObservationKind.Member);
    expect(members).toHaveLength(2);
    const expectedMembers = [
      { index: 0, operation: NativeOperation.PumpMove, phase: "TERMINAL", result_code: "OK", reason: "NONE", effect: "F", basis: "SW",
        payload: { resource_version: 9, requested_steps: -200000, sent_steps: -200000, board_delta: -200000 } },
      { index: 1, operation: NativeOperation.PumpMove, phase: "TERMINAL", result_code: "OK", reason: "NONE", effect: "F", basis: "SW",
        payload: { resource_version: 4, requested_steps: 100000, sent_steps: 100000, board_delta: 100000 } },
    ];
    expect(members.map(record => record.payload.observation)).toEqual(expectedMembers.map(member => ({ kind: ObservationKind.Member, member })));
    const groupTerminal = groupFacts.filter(record => record.payload.observation.kind === ObservationKind.Terminal);
    expect(groupTerminal.map(record => record.payload.observation)).toEqual([{ kind: ObservationKind.Terminal, result: {
      operation: NativeOperation.Parallel, result_code: "OK", reason: "NONE", effect: "F", basis: "SW", payload: { count: 2, members: expectedMembers } } }]);
    expect(members[0]!.record_seq).toBeLessThan(members[1]!.record_seq);
    expect(groupTerminal[0]!.record_seq).toBeLessThan(members[0]!.record_seq);
    const unknownFacts = linkedFacts(groups[1]!), unknownMembers = unknownFacts.filter(record => record.payload.observation.kind === ObservationKind.Member);
    const unknownPayloads = [11, 6].map(resource_version => ({ resource_version, requested_steps: 10, sent_steps: 10, board_delta: null }));
    const expectedUnknown = unknownPayloads.map((payload, index) => ({ index, operation: NativeOperation.PumpMove, phase: "TERMINAL",
      result_code: "UNKNOWN", reason: "OPERATION_TIMEOUT", effect: "U", basis: "UNKNOWN", payload }));
    expect(unknownMembers.map(record => record.payload.observation)).toEqual(expectedUnknown.map(member => ({ kind: ObservationKind.Member, member })));
    const unknownTerminal = unknownFacts.filter(record => record.payload.observation.kind === ObservationKind.Terminal);
    expect(unknownTerminal.map(record => record.payload.observation)).toEqual([{ kind: ObservationKind.Terminal, result: {
      operation: NativeOperation.Parallel, result_code: "UNKNOWN", reason: "OPERATION_TIMEOUT", effect: "U", basis: "UNKNOWN",
      payload: { count: 2, members: expectedUnknown } } }]);
    expect(unknownMembers[0]!.record_seq).toBeLessThan(unknownMembers[1]!.record_seq);
    expect(unknownTerminal[0]!.record_seq).toBeLessThan(unknownMembers[0]!.record_seq);
    const pumpIntents = intents.filter(record => record.payload.command.operation === NativeOperation.PumpMove
      && record.payload.command.params.pump === DeviceResource.Syringe);
    expect(pumpIntents).toHaveLength(2);
    for (const intent of pumpIntents) {
      const command = intent.payload.command;
      if (command.operation !== NativeOperation.PumpMove) throw new Error("Pump intent unavailable.");
      const delta = command.params.delta_steps;
      expect(linkedFacts(intent).filter(record => record.payload.observation.kind === ObservationKind.Terminal)
        .map(record => record.payload.observation)).toEqual([{ kind: ObservationKind.Terminal,
          result: { operation: NativeOperation.PumpMove, result_code: "OK", reason: "NONE", effect: "F", basis: "SW",
            payload: { resource_version: command.params.pump_version + 2, requested_steps: delta, sent_steps: delta, board_delta: delta } } }]);
    }
    expect(pumpIntents.map(record => record.payload.command.params)).toEqual([
      expect.objectContaining({ delta_steps: 100, valve_version: 3 }), expect.objectContaining({ delta_steps: -100, valve_version: 5 })]);
    const stateIntent = intents.findLast(record => record.payload.command.operation === NativeOperation.State
      && record.payload.command.params.resource === DeviceResource.Syringe && record.record_seq < groups[0]!.record_seq);
    if (!stateIntent) throw new Error("Final syringe state unavailable.");
    expect(linkedFacts(stateIntent).map(record => record.payload.observation)).toContainEqual({
      kind: ObservationKind.ResourceState, resource: DeviceResource.Syringe,
      state: expect.objectContaining({ resource_version: 6, estimated_steps: 0, board_steps: 0, busy: false }) });
    expect(lines.some(line => line.includes('"operation":"VALVE"') && line.includes('"applied_us":1500'))).toBe(true);
    expect(lines.some(line => line.includes('"resource":"VALVE"') && line.includes('"output_us":1500'))).toBe(true);
    const stopRecords = parsed.flatMap(record => { const checked = validateStateRecord(record);
      return checked.valid && checked.value.payload.operation === DeviceStateOperation.ConfirmPumpStop ? [checked.value] : []; });
    expect(stopRecords).toHaveLength(1);
    const stopRecord = stopRecords[0]!, stopIntent = intents.find(record => record.payload.operation_id === stopRecord.correlation.operation_id);
    if (!stopIntent) throw new Error("Pump stop intent unavailable.");
    expect(stopIntent.payload.command.operation).toBe(NativeOperation.Halt);
    expect(stopRecord.payload.input_event_ids).toEqual(linkedFacts(stopIntent).filter(record => record.payload.observation.kind === ObservationKind.Terminal).map(record => record.event_id));
    for (const resource of [DeviceResource.Syringe, DeviceResource.Water, DeviceResource.Uv] as const) {
      expect(stopRecord.payload.changes[0].replacement.value.resources[resource].stopped.evidence_ids).toEqual(stopRecord.payload.input_event_ids);
    }
    expect(reader.readDevice(device_id)).toEqual(afterFault);
    expect(await readFile(join(runtime, "journal", "initial.jsonl"))).toEqual(original);
    value(await files.close(recovery.handle));
  }, 30000);
});
