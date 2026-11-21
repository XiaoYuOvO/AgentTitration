import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { SavedObservationStatus } from "../../../contracts/src/journal.js";
import { RuntimeReleaseStatus } from "../../src/ports/platform.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { FileStatus, RuntimeAcquireStatus } from "../../src/ports/platform.js";
import { NativeOperation, DeviceResource } from "../../../contracts/src/device.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import type { FileHandle, FileResult, RuntimeLease } from "../../src/ports/platform.js";
import type { DeviceDescriptor, DeviceEvidence, DevicePort, DeviceTicket } from "../../src/ports/device.js";
import { createDevicePort } from "../../src/infrastructure/device/at1-device-port.js";
import { JournalDevicePolicy } from "../../src/infrastructure/device/journal-device-policy.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import type { RecordData } from "../../src/infrastructure/persistence/journal-codec.js";
import { createDeviceJournalCodec } from "../../src/infrastructure/persistence/device-journal-codec.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import type { RuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import { createSimulatedByteTransport } from "../../src/infrastructure/simulation/simulated-byte-transport.js";

const file_worker = new URL("../../../dist/shared-service/src/infrastructure/platform/file-session-worker.js", import.meta.url);
const pico_worker = new URL("../../../dist/shared-service/src/infrastructure/simulation/simulated-pico-worker.js", import.meta.url);
function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(JSON.stringify(result.error));
  return result.value;
}
function descriptor(command: NativeCommandDescription): DeviceDescriptor {
  const operation_id = randomUUID();
  return { operation_id, unit_id: command.operation === NativeOperation.PumpMove ? randomUUID() : null, command,
    correlation: { purpose: ClientPurpose.Management, operation_id }, resources: command.operation === NativeOperation.PumpMove ? [DeviceResource.Uv] : [],
    member_effects: [], reservation_commit_ids: [], target_operation_id: null,
    snapshot_refs: { config_hash: "0".repeat(64), layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } };
}

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("真实日志与模拟设备发送", () => {
  let runtime: string, ownership: WindowsRuntimeOwnership, lease: RuntimeLease | undefined;
  let files: RuntimeWritableFileSession | undefined, handle: FileHandle, port: DevicePort | undefined;
  let writer: AuthoritativeJournalStore, policy: JournalDevicePolicy, failSync: boolean;
  const observations: DeviceEvidence[] = [], writes: (string | null)[] = [];
  const codec = createDeviceJournalCodec();
  beforeEach(async () => {
    lease = undefined; files = undefined; port = undefined; failSync = false;
    observations.length = 0; writes.length = 0;
    runtime = await mkdtemp(join(tmpdir(), "at-device-journal-"));
    await mkdir(join(runtime, "数据"));
    ownership = new WindowsRuntimeOwnership();
    const acquired = await ownership.acquire(runtime);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    lease = acquired.lease;
    files = value(await startRuntimeWritableFileSession({ ownership, lease, worker_entry: file_worker }));
    handle = value(await files.createExclusive("数据/events.ndjson"));
    const session = files, service_instance_id = randomUUID();
    writer = new AuthoritativeJournalStore({
      files: { appendFull: (file, input) => session.appendFull(file, input), sync: (file) => failSync
        ? Promise.resolve({ status: FileStatus.Fault, error: { operation: "sync", phase: "injected_sync", code: "SYNC_FAILED",
          platform_code: 112, message: "同步失败注入。", write_outcome: WriteOutcome.Uncertain } }) : session.sync(file) },
      handle, codec, service_instance_id, segment_id: randomUUID(), initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    });
    policy = new JournalDevicePolicy({ writer, service_instance_id });
    const inner = createSimulatedByteTransport({ worker_entry: pico_worker, operation_delay_ms: 500 });
    port = createDevicePort({ registry: createNativeCommandRegistry(), policy, transport: {
      write(bytes) { writes.push(writer.status().last_durable_boundary?.event_id ?? null); return inner.write(bytes); },
      onBytes: (listener) => inner.onBytes(listener), onClose: (listener) => inner.onClose(listener), close: () => inner.close(),
    } });
    port.observe((event) => { observations.push(event); });
    expect((await port.synchronize()).status).toBe("synchronized");
  });
  afterEach(async () => {
    await port?.close();
    const drained = await files?.shutdown();
    const released = lease ? await ownership.release(lease) : undefined;
    if (drained?.status === FileStatus.Ok) expect(released?.status).toBe("released");
    if (released?.status === RuntimeReleaseStatus.Released) {
      if (dirname(resolve(runtime)) !== resolve(tmpdir()) || !basename(runtime).startsWith("at-device-journal-")) throw new Error("测试目录超出预期范围。");
      await rm(runtime, { recursive: true, force: true });
    }
  });

  async function start(command: NativeCommandDescription) {
    if (!port) throw new Error("设备端口尚未创建。");
    const input = descriptor(command), ticket = port.submit(input);
    const registered = await ticket.registered;
    if (registered.status !== DeviceTicketStatus.Registered) throw new Error(JSON.stringify(registered));
    expect((await policy.recordRegistered(registered, input.correlation)).status).toBe("durable");
    return { input, ticket };
  }
  async function finish(pending: { input: DeviceDescriptor; ticket: DeviceTicket }) {
    const result = await pending.ticket.terminal;
    if (result.status !== DeviceTicketStatus.Terminal) throw new Error(JSON.stringify(result));
    const saved = [];
    for (const observation of observations.filter((entry) => entry.operation_id === pending.input.operation_id)) {
      const recorded = await policy.recordObservation(observation, pending.input.correlation);
      if (recorded.status !== SavedObservationStatus.Saved) throw new Error(JSON.stringify(recorded));
      saved.push(recorded.fact);
    }
    return { result: result.result, saved };
  }
  async function execute(command: NativeCommandDescription) { return finish(await start(command)); }

  it("真实刷盘后发送UV，保存登记与观测并重读验证完整日志链", async () => {
    expect((await execute({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Uv, position_steps: 0, resource_version: 1 } })).result.result_code).toBe("OK");
    const state = (await execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } })).result;
    if (state.operation !== NativeOperation.State || state.result_code === TerminalCode.Rejected || !("armed" in state.payload)) throw new Error("系统状态缺失。");
    await execute({ operation: NativeOperation.Arm, params: { state_version: state.payload.state_version, profile_version: 1 } });
    const motion = await start({ operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Uv, delta_steps: 500, speed_raw: 1000,
      pump_version: 2, valve_version: 0, timeout_ms: 2000 } });
    expect((await execute({ operation: NativeOperation.Ping, params: {} })).result.result_code).toBe("OK");
    expect((await execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } })).result).toMatchObject({ payload: { mode: "RUNNING" } });
    const completed = await finish(motion);
    expect(completed.result).toMatchObject({ operation: "PMOVE", result_code: "OK", payload: { requested_steps: 500, sent_steps: 500, board_delta: 500 } });
    expect(completed.saved).toEqual(expect.arrayContaining([expect.objectContaining({ operation_id: motion.input.operation_id,
      observation: expect.objectContaining({ kind: "terminal" }) })]));
    if (!files) throw new Error("文件会话缺失。");
    const bytes = Buffer.from(value(await files.read(handle, { offset: 0, max_bytes: 1024 * 1024 })).bytes);
    const records: RecordData[] = [];
    let previous = { record_seq: 0, record_hash: GENESIS_HASH }, offset = 0;
    while (offset < bytes.length) {
      const end = bytes.indexOf(10, offset);
      if (end < 0) throw new Error("日志缺少完整LF行。");
      const record = codec.verifyLine(bytes.subarray(offset, end + 1), previous);
      records.push(record); previous = { record_seq: record.record_seq, record_hash: record.record_hash }; offset = end + 1;
    }
    expect(writes[0]).toBeNull();
    expect(writes.slice(1)).toEqual(records.filter((entry) => entry.event_type === JournalEventType.SendIntent).map((entry) => entry.event_id));
    expect(records.filter((entry) => entry.event_type === JournalEventType.ProtocolRegistered)).toHaveLength(6);
    expect(writer.status().last_durable_boundary).toMatchObject(previous);
    expect(completed.saved.every((fact) => records.some((entry) => entry.event_id === fact.event_id && entry.event_type === JournalEventType.DeviceObservation))).toBe(true);
    expect(policy.status()).toMatchObject({ fault: null, unpersisted_records: 0, dropped_records: 0 });
  });

  it("完整行追加后同步失败保持未提交，受限PING继续且保留未持久化证据", async () => {
    if (!port || !files) throw new Error("端口缺失。");
    failSync = true;
    const old = port.submit(descriptor({ operation: NativeOperation.Ping, params: {} }));
    expect((await old.registered).status).toBe("not_submitted");
    expect((await old.terminal).status).toBe("not_submitted");
    expect(writes).toHaveLength(1);
    expect(writer.status()).toMatchObject({ storage_epoch: 2, last_durable_boundary: null, fault: { phase: "sync", write_outcome: WriteOutcome.Uncertain } });
    expect(policy.authorization()).toEqual({ mode: "restricted_stop", storage_epoch: 2 });
    expect(value(await files.read(handle, { offset: 0, max_bytes: 1024 * 1024 })).bytes.at(-1)).toBe(10);
    const restricted = port.submit(descriptor({ operation: NativeOperation.Ping, params: {} }));
    expect(await restricted.registered).toMatchObject({ status: "registered", pico_request_id: 1 });
    expect(await restricted.terminal).toMatchObject({ status: "terminal", result: { result_code: "OK" } });
    expect(writes).toHaveLength(2);
    expect(writer.status().last_durable_boundary).toBeNull();
    expect(policy.status().unpersisted_records).toBeGreaterThanOrEqual(2);
    expect(policy.unpersistedEvidence().some((entry) => "command" in entry && entry.command.operation === NativeOperation.Ping)).toBe(true);
  });
});
