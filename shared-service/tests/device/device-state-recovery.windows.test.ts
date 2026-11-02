import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { DeviceStateEvidenceSchema } from "../../../contracts/src/device-state-commit.js";
import { ObservationKind, SavedObservationStatus, WriteStatus } from "../../../contracts/src/journal.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { RuntimeInitializationStatus } from "../../../contracts/src/runtime-initialization.js";
import { prepareDeviceStateCommit } from "../../src/application/device/prepare-device-state.js";
import { createDevicePort } from "../../src/infrastructure/device/at1-device-port.js";
import { JournalDevicePolicy } from "../../src/infrastructure/device/journal-device-policy.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeAppendSession } from "../../src/infrastructure/platform/runtime-read-session.js";
import type { RuntimeAppendSession } from "../../src/infrastructure/platform/runtime-read-session.js";
import { initializeRuntime } from "../../src/infrastructure/runtime/initialize-runtime.js";
import { recoverRuntimeJournal } from "../../src/infrastructure/runtime/recover-runtime-journal.js";
import { RuntimeRecoveryStatus } from "../../src/infrastructure/runtime/runtime-recovery-types.js";
import { createSimulatedByteTransport } from "../../src/infrastructure/simulation/simulated-byte-transport.js";
import { DeviceTicketStatus, SynchronizationStatus } from "../../src/ports/device.js";
import type { DeviceEvidence, DevicePort } from "../../src/ports/device.js";
import { FileStatus, RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../src/ports/platform.js";
import type { FileResult, RuntimeLease } from "../../src/ports/platform.js";

const worker_entry = new URL("../../../dist/shared-service/src/infrastructure/platform/read-session-worker.js", import.meta.url);
const pico_entry = new URL("../../../dist/shared-service/src/infrastructure/simulation/simulated-pico-worker.js", import.meta.url);
function value<T>(result: FileResult<T>): T { if (result.status === FileStatus.Fault) throw new Error(result.error.code); return result.value; }
const validateEvidence = createValidator(DeviceStateEvidenceSchema);
describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("恢复后真实文件与模拟Pico的设备状态", () => {
  let root: string, runtime: string, ownership: WindowsRuntimeOwnership, lease: RuntimeLease, files: RuntimeAppendSession, port: DevicePort | undefined;
  beforeEach(async () => {
    port = undefined; root = await mkdtemp(join(tmpdir(), "at-device-state-")); runtime = join(root, "runtime");
    expect((await initializeRuntime(runtime, worker_entry)).result.status).toBe(RuntimeInitializationStatus.Initialized);
    ownership = new WindowsRuntimeOwnership();
    const acquired = await ownership.acquire(runtime);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    lease = acquired.lease; files = value(await startRuntimeAppendSession({ ownership, lease, worker_entry }));
  }, 60000);
  afterEach(async () => {
    await port?.close();
    expect((await files.shutdown()).status).toBe(FileStatus.Ok);
    expect((await ownership.release(lease)).status).toBe(RuntimeReleaseStatus.Released);
    const target = resolve(root);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("at-device-state-")) throw new Error("测试目录超出预期范围。");
    await rm(target, { recursive: true, force: true });
  }, 30000);
  it("新连接的STATE事实更新恢复设备，重读发布链相同且不取得停止或能力依据", async () => {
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
    for (const resource of [DeviceResource.System, DeviceResource.Uv] as const) {
      const operation_id = randomUUID(), correlation = { operation_id };
      const ticket = device.submit({ operation_id, unit_id: null, command: { operation: NativeOperation.State, params: { resource } },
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
        if (observed.observation.kind !== ObservationKind.SystemState && observed.observation.kind !== ObservationKind.ResourceState) continue;
        const { event_id, ...fact } = saved.fact, evidence = validateEvidence({ event_id, fact });
        if (!evidence.valid) throw new Error("Invalid current state evidence.");
        expect((await writer.commit(prepareDeviceStateCommit({ device: writer.readDevice(device_id)!, evidence: evidence.value, commit_id: randomUUID() }))).status)
          .toBe(WriteStatus.Durable);
        applied = true;
      }
      expect(applied).toBe(true);
    }
    const current = writer.readDevice(device_id)!;
    expect(current.version).toBe(before.version + 2);
    expect(current.value.communication_generation).toBe(synchronized.communication_generation);
    expect(current.value.armed).toMatchObject({ knowledge: "known", value: false, basis: "board_reported" });
    expect(current.value.resources.UV.reference).toMatchObject({ knowledge: "known", value: "NONE" });
    expect(current.value.resources.UV.stopped).toMatchObject({ knowledge: "unknown", candidate: before.value.resources.UV.stopped.candidate });
    expect(current.value.capabilities).toEqual(before.value.capabilities);
    expect(current.value.liquid_path).toEqual(before.value.liquid_path);
    const reader = new PublishedJournalReader(files, 3);
    expect((await reader.read()).status).toBe("verified_prefix");
    expect(reader.readDevice(device_id)).toEqual(current);
    expect(await readFile(join(runtime, "journal", "initial.jsonl"))).toEqual(original);
    value(await files.close(recovery.handle));
  }, 30000);
});
