import { NativeOperation, DeviceResource } from "../../../contracts/src/device.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { DeviceTicketStatus, SendAuthorizationMode } from "../../src/ports/device.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import type { NativeResult, SystemState } from "../../../contracts/src/device-results.js";
import type { DurableReceipt, SendIntentPayload, WriteResult } from "../../../contracts/src/journal.js";
import type { ByteTransport, DeviceDescriptor, DeviceEvidence, DevicePort, DeviceSendPolicy } from "../../src/ports/device.js";
import { RuntimeHeartbeat } from "../../src/infrastructure/runtime/runtime-heartbeat.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { createDeviceJournalCodec } from "../../src/infrastructure/persistence/device-journal-codec.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createDevicePort, type RuntimeDevicePort } from "../../src/infrastructure/device/at1-device-port.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";
import { createSimulatedByteTransport } from "../../src/infrastructure/simulation/simulated-byte-transport.js";

const worker_entry = new URL("../../../dist/shared-service/src/infrastructure/simulation/simulated-pico-worker.js", import.meta.url);
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => { resolve = complete; });
  return { promise, resolve };
}
function receipt(storage_epoch = 1): DurableReceipt {
  return { event_id: randomUUID(), record_seq: 1, record_hash: "0".repeat(64), segment_id: randomUUID(), storage_epoch };
}
function descriptor(command: NativeCommandDescription): DeviceDescriptor {
  const operation_id = randomUUID();
  return { operation_id, unit_id: command.operation === NativeOperation.PumpMove ? randomUUID() : null, command,
    correlation: { purpose: ClientPurpose.Mcp, operation_id }, resources: command.operation === NativeOperation.PumpMove ? [command.params.pump] : [],
    member_effects: [], reservation_commit_ids: [], target_operation_id: null,
    snapshot_refs: { config_hash: "0".repeat(64), layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } };
}
async function execute(port: DevicePort, command: NativeCommandDescription): Promise<NativeResult> {
  const ticket = port.submit(descriptor(command));
  const registered = await ticket.registered;
  if (registered.status !== DeviceTicketStatus.Registered) throw new Error(JSON.stringify(registered));
  const terminal = await ticket.terminal;
  if (terminal.status !== DeviceTicketStatus.Terminal) throw new Error(JSON.stringify(terminal));
  return terminal.result;
}
function system(result: NativeResult): SystemState {
  if (result.operation !== NativeOperation.State || result.result_code === TerminalCode.Rejected || !("armed" in result.payload)) throw new Error("未取得系统状态。");
  return result.payload;
}
async function withPort(
  run: (port: RuntimeDevicePort, writes: Uint8Array[], intents: SendIntentPayload[]) => Promise<void>, overrides: Partial<DeviceSendPolicy> = {},
) {
  const inner = createSimulatedByteTransport({ worker_entry, operation_delay_ms: 500 });
  const writes: Uint8Array[] = [], intents: SendIntentPayload[] = [];
  const transport: ByteTransport = {
    write(bytes) { writes.push(new Uint8Array(bytes)); return inner.write(bytes); },
    onBytes: (listener) => inner.onBytes(listener), onClose: (listener) => inner.onClose(listener), close: () => inner.close(),
  };
  const policy: DeviceSendPolicy = {
    authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: 1 }),
    beforeSend: async (intent) => { intents.push(structuredClone(intent)); return { status: WriteStatus.Durable, receipt: receipt() }; },
    recordUnpersisted: () => {}, ...overrides,
  };
  const port = createDevicePort({ transport, registry: createNativeCommandRegistry(), policy });
  try { await run(port, writes, intents); }
  finally { await port.close(); }
}

describe("唯一发送器与独立模拟 Pico", () => {
  it("60 次定时保活只刷盘一次，保留原帧，人工 PING 和失败单独留证", async () => {
    await withPort(async (port, writes, intents) => {
      const rows: Parameters<AuthoritativeJournalStore["recordHeartbeat"]>[0][] = [];
      const files = new MemoryJournalFiles();
      const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: createDeviceJournalCodec(), initial_offset: 0,
        last_durable_boundary: null, storage_epoch: 1, service_instance_id: randomUUID(), segment_id: randomUUID() });
      let tick = 0;
      const heartbeat = new RuntimeHeartbeat(port, { recordHeartbeat: async row => {
        rows.push(row);
        return writer.recordHeartbeat(row);
      } }, descriptor({ operation: NativeOperation.Ping, params: {} }).snapshot_refs, () => tick);
      await port.synchronize();
      for (let i = 0; i < 59; i++) { tick += 100; await heartbeat.pulse(); }
      expect(rows).toHaveLength(0);
      await heartbeat.pulse();
      expect(rows).toHaveLength(1);
      await heartbeat.flush();
      expect(files.calls).toEqual(["append", "sync"]);
      const window = rows[0]!;
      if (window.event_type !== JournalEventType.HeartbeatWindow) throw new Error("Expected heartbeat window");
      expect(window.payload).toMatchObject({ count: 60, first_request_id: 1, last_request_id: 60, max_gap_ms: 100 });
      expect(window.payload.samples).toHaveLength(60);
      for (const [index, sample] of window.payload.samples.entries()) {
        expect(sample.frames[0]).toBe(Buffer.from(writes[index + 1]!).toString("ascii"));
        expect(sample.frames[1]).toContain(`AT1|A|${index + 1}|`);
        expect(sample.frames[2]).toContain(`AT1|R|${index + 1}|`);
      }
      await heartbeat.pulse();
      await execute(port, { operation: NativeOperation.Ping, params: {} });
      await heartbeat.pulse();
      expect(intents.map(intent => intent.pico_request_id)).toEqual([62]);
      expect(rows[1]?.payload).toMatchObject({ first_request_id: 61, count: 1 });
      tick += 30_000;
      await heartbeat.flushDue();
      expect(rows[2]?.payload).toMatchObject({ first_request_id: 63, count: 1 });
      await port.close();
      await expect(heartbeat.pulse()).rejects.toThrow();
      expect(files.calls.filter(call => call === "sync")).toHaveLength(4);
      expect(rows[3]).toMatchObject({ event_type: JournalEventType.HeartbeatFailure, payload: { registered: false, pico_request_id: null } });
    });
  });

  it("保活窗口等候持久化期间仍可发送 PING 和停止；排空等待全部证据并报告拒绝", async () => {
    await withPort(async (port, writes) => {
      const held = deferred<WriteResult>(), ids: number[] = [];
      let rejected = false;
      const heartbeat = new RuntimeHeartbeat(port, { recordHeartbeat: async row => {
        if (row.event_type === JournalEventType.HeartbeatWindow) ids.push(row.payload.first_request_id);
        return rejected ? { status: WriteStatus.Rejected, code: WriteRejectionCode.Validation, message: "queue full" } : held.promise;
      } }, descriptor({ operation: NativeOperation.Ping, params: {} }).snapshot_refs);
      await port.synchronize();
      await heartbeat.pulse();
      await execute(port, { operation: NativeOperation.Ping, params: {} });
      await heartbeat.pulse();
      await heartbeat.pulse();
      expect(writes).toHaveLength(5);
      const current = system(await execute(port, { operation: NativeOperation.State, params: { resource: DeviceResource.System } }));
      expect(await execute(port, { operation: NativeOperation.Halt, params: { target_id: 0, state_version: current.state_version } })).toMatchObject({ result_code: TerminalCode.Ok });
      let drained = false;
      const draining = heartbeat.flush().then(() => { drained = true; });
      await Promise.resolve();
      expect(drained).toBe(false);
      held.resolve({ status: WriteStatus.Durable, receipt: receipt() });
      await draining;
      expect(ids).toEqual([1, 3]);
      rejected = true;
      await heartbeat.pulse();
      await expect(heartbeat.flush()).rejects.toThrow("保活证据未持久化");
    });
  });

  it("显式参考和许可后执行 UV，登记后可查询且终态保存确认量", async () => {
    await withPort(async (port, writes, intents) => {
      const evidence: DeviceEvidence[] = [];
      port.observe((event) => { evidence.push(event); });
      expect((await port.synchronize()).status).toBe("synchronized");
      expect(port.snapshot().system).toBeNull();
      expect(await execute(port, { operation: NativeOperation.Reference, params: { resource: DeviceResource.Uv, position_steps: 0, resource_version: 1 } }))
        .toMatchObject({ operation: "REF", result_code: "OK", payload: { resource_version: 2, ref_kind: "MANUAL" } });
      const state = system(await execute(port, { operation: NativeOperation.State, params: { resource: DeviceResource.System } }));
      expect(await execute(port, { operation: NativeOperation.Arm, params: { state_version: state.state_version, profile_version: 1 } }))
        .toMatchObject({ operation: "ARM", result_code: "OK", payload: { mode: "IDLE" } });
      const motion = port.submit(descriptor({ operation: NativeOperation.PumpMove, params: {
        pump: DeviceResource.Uv, delta_steps: 500, speed_raw: 1000, pump_version: 2, valve_version: 0, timeout_ms: 2000,
      } }));
      const registered = await motion.registered;
      expect(registered.status).toBe("registered");
      expect(await execute(port, { operation: NativeOperation.Ping, params: {} })).toMatchObject({ result_code: "OK" });
      expect(system(await execute(port, { operation: NativeOperation.State, params: { resource: DeviceResource.System } }))).toMatchObject({ mode: "RUNNING", active_operation: "PMOVE" });
      expect(await motion.terminal).toMatchObject({ status: "terminal", operation_id: motion.operation_id,
        result: { operation: "PMOVE", result_code: "OK", effect: "F", payload: { requested_steps: 500, sent_steps: 500, board_delta: 500 } } });
      expect(await execute(port, { operation: NativeOperation.State, params: { resource: DeviceResource.Uv } }))
        .toMatchObject({ result_code: "OK", payload: { estimated_steps: 500, board_steps: 500, busy: false } });
      expect(intents.map((intent) => intent.pico_request_id)).toEqual(intents.map((_, index) => index + 1));
      expect(writes).toHaveLength(intents.length + 1);
      expect(evidence).toEqual(expect.arrayContaining([expect.objectContaining({ operation_id: motion.operation_id,
        communication_generation: port.snapshot().communication_generation,
        originating_communication_generation: port.snapshot().communication_generation,
        observation: expect.objectContaining({ kind: "terminal", result: expect.objectContaining({ operation: "PMOVE", result_code: "OK" }) }),
      })]));
    });
  });

  it("发送意图刷盘回执未完成时不写字节", async () => {
    const reached = deferred<void>(), durable = deferred<WriteResult>();
    await withPort(async (port, writes) => {
      expect((await port.synchronize()).status).toBe("synchronized");
      const ticket = port.submit(descriptor({ operation: NativeOperation.Ping, params: {} }));
      await reached.promise;
      expect(writes).toHaveLength(1);
      durable.resolve({ status: WriteStatus.Durable, receipt: receipt() });
      expect((await ticket.registered).status).toBe("registered");
      expect(await ticket.terminal).toMatchObject({ status: "terminal", result: { operation: "PING", result_code: "OK" } });
      expect(writes).toHaveLength(2);
    }, { beforeSend: () => { reached.resolve(); return durable.promise; } });
  });

  it("存储代次改变拒绝旧回执，受限 PING 从未消耗的编号继续", async () => {
    const reached = deferred<void>(), durable = deferred<WriteResult>();
    let epoch = 1, restricted = false;
    const unpersisted: Parameters<DeviceSendPolicy["recordUnpersisted"]>[0][] = [];
    await withPort(async (port, writes) => {
      expect((await port.synchronize()).status).toBe("synchronized");
      const old = port.submit(descriptor({ operation: NativeOperation.Ping, params: {} }));
      await reached.promise;
      epoch = 2; restricted = true;
      expect(writes).toHaveLength(1);
      const current = port.submit(descriptor({ operation: NativeOperation.Ping, params: {} }));
      expect((await old.registered).status).toBe("not_submitted");
      expect((await old.terminal).status).toBe("not_submitted");
      expect(await current.registered).toMatchObject({ status: "registered", pico_request_id: 1 });
      expect(await current.terminal).toMatchObject({ status: "terminal", result: { result_code: "OK" } });
      durable.resolve({ status: WriteStatus.Durable, receipt: receipt(1) });
      await Promise.resolve();
      expect(unpersisted.filter((entry) => "command" in entry)).toHaveLength(1);
      expect(writes).toHaveLength(2);
    }, {
      authorization: () => ({ mode: restricted ? SendAuthorizationMode.RestrictedStop : SendAuthorizationMode.Normal, storage_epoch: epoch }),
      beforeSend: () => { reached.resolve(); return durable.promise; }, recordUnpersisted: (evidence) => { unpersisted.push(evidence); },
    });
  });

  it("记录受限发送意图时存储纪元变化，发送器拒绝旧票据", async () => {
    let epoch = 1;
    await withPort(async (port, writes) => {
      expect((await port.synchronize()).status).toBe("synchronized");
      const ticket = port.submit(descriptor({ operation: NativeOperation.Ping, params: {} }));
      expect(await ticket.terminal).toMatchObject({ status: "not_submitted", code: "AUTHORIZATION_CHANGED" });
      expect(writes).toHaveLength(1);
    }, {
      authorization: () => ({ mode: SendAuthorizationMode.RestrictedStop, storage_epoch: epoch }),
      recordUnpersisted: (entry) => { if ("command" in entry) epoch += 1; },
    });
  });
});
