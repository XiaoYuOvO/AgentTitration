import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ByteWriteOutcome, FrameKind, SendAuthorizationMode } from "../../src/ports/device.js";
import type { ByteTransport, DeviceDescriptor, DeviceSendPolicy } from "../../src/ports/device.js";
import { createDevicePort } from "../../src/infrastructure/device/at1-device-port.js";
import { encodeFrame } from "../../src/infrastructure/device/framing.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";
import { SimulatedPico } from "../../src/infrastructure/simulation/simulated-pico.js";

function descriptor(): DeviceDescriptor {
  const operation_id = randomUUID();
  return { operation_id, unit_id: null, command: { operation: NativeOperation.Ping, params: {} },
    correlation: { purpose: ClientPurpose.Mcp, operation_id }, resources: [], member_effects: [],
    snapshot_refs: { config_hash: "0".repeat(64), layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) },
    reservation_commit_ids: [], target_operation_id: null };
}
function device(beforeSend?: DeviceSendPolicy["beforeSend"]) {
  const bytesListeners = new Set<(bytes: Uint8Array) => void>();
  const closeListeners = new Set<(code: string) => void>();
  const receive = (bytes: Uint8Array) => { for (const listener of bytesListeners) listener(bytes); };
  const pico = new SimulatedPico(receive);
  const transport: ByteTransport = {
    async write(bytes) { pico.receive(bytes, 0); return { outcome: ByteWriteOutcome.Written, bytes_written: bytes.length, code: null }; },
    onBytes(listener) { bytesListeners.add(listener); return () => { bytesListeners.delete(listener); }; },
    onClose(listener) { closeListeners.add(listener); return () => { closeListeners.delete(listener); }; },
    async close() {},
  };
  const port = createDevicePort({ transport, registry: createNativeCommandRegistry(), policy: {
    authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: 1 }),
    beforeSend: beforeSend ?? (async () => ({ status: WriteStatus.Durable, receipt: {
      event_id: randomUUID(), record_seq: 1, record_hash: "0".repeat(64), segment_id: randomUUID(), storage_epoch: 1,
    } })), recordUnpersisted: () => {},
  } });
  return { port, receive, closeTransport: (code: string) => { for (const listener of closeListeners) listener(code); } };
}

describe("AT1 本地错误与开放汇总", () => {
  it("发送意图失败保持本地拒绝码", async () => {
    const { port } = device(async () => { throw new Error("storage rejected"); });
    try {
      expect(await port.synchronize()).toMatchObject({ status: "synchronized" });
      const ticket = port.submit(descriptor());
      await expect(ticket.registered).resolves.toMatchObject({ status: "not_submitted", code: "SEND_INTENT_FAILED" });
      await expect(ticket.terminal).resolves.toMatchObject({ status: "not_submitted", code: "SEND_INTENT_FAILED" });
    } finally { await port.close(); }
  });

  it("协议错误使通信失步，传输扩展码原样进入未完成票据", async () => {
    const { port, receive, closeTransport } = device(() => new Promise(() => {}));
    try {
      expect(await port.synchronize()).toMatchObject({ status: "synchronized" });
      const rejected = port.submit(descriptor());
      receive(encodeFrame({ kind: FrameKind.E, id: 0, code: "ERROR", data: "SEQUENCE_GAP,2,1,3" }, 4096));
      await expect(rejected.terminal).resolves.toMatchObject({ status: "not_submitted", code: "PROTOCOL_ERROR" });
      expect(await port.synchronize()).toMatchObject({ status: "synchronized" });
      const pending = port.submit(descriptor());
      closeTransport("backend_specific_fault");
      await expect(pending.terminal).resolves.toMatchObject({ status: "not_submitted", code: "backend_specific_fault" });
      await expect(port.synchronize()).resolves.toEqual({ status: "failed", code: "CLOSED" });
    } finally { await port.close(); }
  });
});
