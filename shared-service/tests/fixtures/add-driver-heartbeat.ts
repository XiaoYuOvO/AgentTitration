import { randomUUID } from "node:crypto";
import { NativeOperation } from "../../../contracts/src/device.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { DeviceTicketStatus, SendAuthorizationMode } from "../../src/ports/device.js";
import type { waterPositionRuntime } from "./water-position-runtime.js";

type PositionRuntime = Awaited<ReturnType<typeof waterPositionRuntime>>;
type Runtime = Pick<PositionRuntime, "port" | "policy"> & Readonly<{ options: Pick<PositionRuntime["options"], "snapshot_refs"> }>;
export function addDriverHeartbeat(env: Runtime) {
  const snapshot_refs = { ...env.options.snapshot_refs };
  let pending: Promise<void> | null = null, failure: unknown = null, timer: ReturnType<typeof setInterval> | null = null;
  async function ping(): Promise<void> {
    const operation_id = randomUUID(), correlation = { operation_id }, ticket = env.port.submit({ operation_id, unit_id: null,
      command: { operation: NativeOperation.Ping, params: {} }, correlation, resources: [], member_effects: [], snapshot_refs,
      reservation_commit_ids: [], target_operation_id: null });
    const registered = await ticket.registered;
    if (registered.status !== DeviceTicketStatus.Registered) throw new Error(`PING registration failed: ${JSON.stringify({ registered, communication: env.port.snapshot(), authorization: env.policy.authorization() })}`);
    const saved = await env.policy.recordRegistered(registered, correlation);
    if (saved.status !== WriteStatus.Durable) throw new Error(`PING registration persistence failed: ${JSON.stringify(saved)}`);
    const terminal = await ticket.terminal;
    if (terminal.status !== DeviceTicketStatus.Terminal || terminal.result.result_code !== TerminalCode.Ok)
      throw new Error(`PING terminal failed: ${JSON.stringify({ terminal, communication: env.port.snapshot(), authorization: env.policy.authorization() })}`);
  }
  function resumeHeartbeat(): void {
    if (timer !== null) return;
    timer = setInterval(() => {
      if (pending !== null || failure !== null || env.policy.authorization().mode !== SendAuthorizationMode.Normal) return;
      pending = ping().catch((error: unknown) => { failure = error; }).finally(() => { pending = null; });
    }, 500);
  }
  async function pauseHeartbeat(): Promise<void> {
    if (timer !== null) clearInterval(timer); timer = null; await pending;
    if (failure !== null && env.policy.authorization().mode === SendAuthorizationMode.Normal) throw failure;
  }
  async function close(): Promise<void> { try { await pauseHeartbeat(); } finally { await env.port.close(); } }
  resumeHeartbeat(); return { ping, pauseHeartbeat, resumeHeartbeat, close };
}
