import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { M1DeviceObservationSchema } from "../../../contracts/src/device-observation.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteStatus } from "../../../contracts/src/journal.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { createDevicePort } from "../../src/infrastructure/device/at1-device-port.js";
import { DevicePortErrorCode } from "../../src/infrastructure/device/at1-error-codes.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";
import { openVirtualSerialTransport, verifyVirtualSerialPair } from "../../src/infrastructure/device/virtual-serial-transport.js";
import { DeviceTicketStatus, SendAuthorizationMode, SynchronizationStatus } from "../../src/ports/device.js";
import type { DeviceDescriptor, DeviceSendPolicy } from "../../src/ports/device.js";

const names = process.env["AT1_VIRTUAL_SERIAL_PAIR"]?.split(",");
const hash = "0".repeat(64);
function descriptor(command: NativeCommandDescription = { operation: NativeOperation.Ping, params: {} }): DeviceDescriptor {
  const operation_id = randomUUID();
  return { operation_id, unit_id: null, command, correlation: { operation_id },
    resources: [], member_effects: [], reservation_commit_ids: [], target_operation_id: null,
    snapshot_refs: { config_hash: hash, layout_hash: hash, calibration_hash: hash } };
}

it.skipIf(process.platform !== "win32" || !names)("经 com0com 串口与独立模拟 Pico 同步、登记并检测退出", async () => {
  const pair = await verifyVirtualSerialPair(names!);
  const transport = await openVirtualSerialTransport(pair[0]);
  const entry = fileURLToPath(new URL("../fixtures/virtual-serial-pico.mjs", import.meta.url));
  const child = spawn(process.execPath, [entry, ...names!], { stdio: ["ignore", "inherit", "inherit", "ipc"], windowsHide: true });
  const exited = once(child, "close");
  const observed: number[] = [];
  const policy: DeviceSendPolicy = {
    authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: 1 }),
    async beforeSend(intent) {
      observed.push(intent.pico_request_id);
      return { status: WriteStatus.Durable, receipt: { event_id: randomUUID(), record_seq: observed.length,
        record_hash: hash, segment_id: randomUUID(), storage_epoch: 1 } };
    },
    recordUnpersisted() {},
  };
  const port = createDevicePort({ transport, policy, registry: createNativeCommandRegistry(), ack_timeout_ms: 500, sync_timeout_ms: 2000 });
  try {
    const initialized = await Promise.race([once(child, "message", { signal: AbortSignal.timeout(10000) }), exited]);
    expect(initialized[0]).toBe("ready");
    const first = await port.synchronize();
    if (first.status !== SynchronizationStatus.Synchronized) throw new Error("AT1 synchronization required.");
    const beforeExit = port.submit(descriptor());
    expect(await beforeExit.registered).toMatchObject({ status: DeviceTicketStatus.Registered, pico_request_id: 1 });
    expect(await beforeExit.terminal).toMatchObject({ status: DeviceTicketStatus.Terminal,
      result: { operation: NativeOperation.Ping, result_code: TerminalCode.Ok } });
    const halt = port.submit(descriptor({ operation: NativeOperation.Halt, params: { target_id: 0, state_version: first.snapshot.state_version } }));
    const stopped = await halt.terminal;
    if (stopped.status !== DeviceTicketStatus.Terminal || stopped.result.operation !== NativeOperation.Halt || stopped.result.result_code !== TerminalCode.Ok) {
      throw new Error("Confirmed HALT required.");
    }
    const next = await port.synchronize();
    expect(next).toMatchObject({ status: SynchronizationStatus.Synchronized });
    expect(port.snapshot().communication_generation).not.toBe(first.communication_generation);
    const query = port.submit(descriptor({ operation: NativeOperation.Result, params: { target_id: stopped.pico_request_id } }));
    const recovered = await query.terminal;
    if (recovered.status !== DeviceTicketStatus.Terminal) throw new Error("Retained stop result unavailable.");
    expect(recovered.result).toMatchObject({ operation: NativeOperation.Result, result_code: TerminalCode.Ok,
      payload: { target_id: stopped.pico_request_id, operation: NativeOperation.Halt, result_code: TerminalCode.Ok,
        original_data: { payload: stopped.result.payload } } });
    expect(createValidator(M1DeviceObservationSchema)({ kind: ObservationKind.Terminal, result: recovered.result }).valid).toBe(true);
    child.send("stop");
    expect((await exited)[0]).toBe(0);
    const afterExit = port.submit(descriptor());
    expect(await afterExit.registered).toMatchObject({ status: DeviceTicketStatus.PossiblySubmitted, code: DevicePortErrorCode.AckTimeout });
    expect(await afterExit.terminal).toMatchObject({ status: DeviceTicketStatus.PossiblySubmitted });
    expect(port.snapshot().communication_generation).toBeNull();
    expect(observed).toEqual([1, 2, 3, 4]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    await port.close();
  }
}, 20000);
