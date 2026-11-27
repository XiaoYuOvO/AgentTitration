import { randomUUID } from "node:crypto";
import { NativeOperation } from "../../../../contracts/src/device.js";
import { TerminalCode } from "../../../../contracts/src/device-results.js";
import { HeartbeatFailureReason, type HeartbeatFailure, type HeartbeatWindow } from "../../../../contracts/src/heartbeat-journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { WriteStatus, type SendIntentPayload } from "../../../../contracts/src/journal.js";
import { DeviceTicketStatus, type DeviceEvidence, type DeviceTerminal, type Registered, type TransportUncertainty } from "../../ports/device.js";
import type { RuntimeDevicePort } from "../device/at1-device-port.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";

type Trace = { operation_id: string; frames: string[]; started: number };
type HeartbeatDevice = Pick<RuntimeDevicePort, "snapshot" | "observe" | "submitHeartbeat">;
export class HeartbeatStorageError extends Error {}

function successfulPing(terminal: DeviceTerminal, generation: string | null) {
  if (terminal.status === DeviceTicketStatus.Terminal && terminal.communication_generation === generation
    && terminal.result.operation === NativeOperation.Ping && terminal.result.result_code === TerminalCode.Ok) return terminal.result.payload;
  return null;
}

function failureReason(registration: Registered | TransportUncertainty, terminal: DeviceTerminal): HeartbeatFailureReason {
  if (registration.status !== DeviceTicketStatus.Registered) return HeartbeatFailureReason.RegistrationFailed;
  if (terminal.status !== DeviceTicketStatus.Terminal) return HeartbeatFailureReason.TerminalUnavailable;
  return terminal.result.result_code === TerminalCode.Ok ? HeartbeatFailureReason.GenerationChanged : HeartbeatFailureReason.CommandFailed;
}

export class RuntimeHeartbeat {
  private window: HeartbeatWindow | null = null;
  private readonly writing = new Set<Promise<void>>();
  private writeError: HeartbeatStorageError | undefined;
  private opened = 0;
  private lastSuccess: { at: string; tick: number } | null = null;

  constructor(private readonly device: HeartbeatDevice, private readonly writer: Pick<AuthoritativeJournalStore, "recordHeartbeat">,
    private readonly refs: SendIntentPayload["snapshot_refs"], private readonly tick = () => performance.now()) {}

  async flush(): Promise<void> {
    this.submitWindow();
    await Promise.all(this.writing);
    this.checkStorage();
  }
  private checkStorage() {
    if (this.writeError) throw this.writeError;
  }
  private submitWindow() {
    const payload = this.window;
    if (!payload) return;
    this.window = null;
    const saving = this.writer.recordHeartbeat({ event_type: JournalEventType.HeartbeatWindow, payload }).then(saved => {
      if (saved.status !== WriteStatus.Durable) this.writeError ??= new HeartbeatStorageError(`保活证据未持久化：${saved.code}。`);
    }, cause => { this.writeError ??= new HeartbeatStorageError("保活证据写入失败。", { cause }); });
    this.writing.add(saving);
    void saving.then(() => this.writing.delete(saving));
  }

  async flushDue(): Promise<void> {
    this.checkStorage();
    if (this.window && this.tick() - this.opened >= 30_000) this.submitWindow();
  }

  async pulse(): Promise<void> {
    this.checkStorage();
    const trace: Trace = { operation_id: randomUUID(), started: this.tick(), frames: [] };
    const evidence: DeviceEvidence[] = [];
    const generation = this.device.snapshot().communication_generation;
    const unsubscribe = this.device.observe(row => {
      if (row.operation_id === trace.operation_id && evidence.length < 16) evidence.push(row);
    });
    try {
      const ticket = this.device.submitHeartbeat(trace.operation_id, this.refs, frame => {
        if (trace.frames.length < 8) trace.frames.push(frame);
      });
      const [registration, terminal] = await Promise.all([ticket.registered, ticket.terminal]);
      const ping = successfulPing(terminal, generation);
      if (ping && registration.status === DeviceTicketStatus.Registered) {
        const { state_version, heartbeat_remaining_ms } = ping;
        return await this.success(trace, registration, state_version, heartbeat_remaining_ms);
      }
      const payload: HeartbeatFailure = {
        operation_id: trace.operation_id, communication_generation: terminal.communication_generation ?? generation,
        pico_request_id: terminal.pico_request_id, registered: registration.status === DeviceTicketStatus.Registered,
        reason: failureReason(registration, terminal), detail: terminal.status === DeviceTicketStatus.Terminal ? terminal.result.reason : terminal.code,
        last_success_at: this.lastSuccess?.at ?? null, frames: trace.frames, observations: evidence.map(({ observed_at, observation }) => ({ observed_at, observation })),
      };
      await this.flush();
      const saved = await this.writer.recordHeartbeat({ event_type: JournalEventType.HeartbeatFailure, payload });
      if (saved.status !== WriteStatus.Durable) throw new Error("Heartbeat failure was not durable.");
      throw new Error(payload.detail);
    } finally {
      unsubscribe();
    }
  }

  private success(trace: Trace, registration: Registered, state_version: number, remaining: number): void {
    const end = this.tick(), at = new Date().toISOString();
    const duration_ms = Math.max(0, Math.round(end - trace.started));
    const { pico_request_id: id, communication_generation } = registration;
    if (this.window && (this.window.state_version !== state_version || this.window.communication_generation !== communication_generation
      || this.window.last_request_id + 1 !== id || end - this.opened >= 30_000)) this.submitWindow();
    if (!this.window) {
      this.opened = end;
      this.window = { communication_generation, state_version, first_request_id: id, last_request_id: id,
        first_at: at, last_at: at, count: 0, max_gap_ms: 0, min_duration_ms: duration_ms, max_duration_ms: duration_ms,
        min_remaining_ms: remaining, samples: [] };
    }
    const window = this.window;
    window.last_request_id = id;
    window.last_at = at;
    window.count++;
    if (this.lastSuccess) window.max_gap_ms = Math.max(window.max_gap_ms, Math.round(end - this.lastSuccess.tick));
    this.lastSuccess = { at, tick: end };
    window.min_remaining_ms = Math.min(window.min_remaining_ms, remaining);
    window.min_duration_ms = Math.min(window.min_duration_ms, duration_ms);
    window.max_duration_ms = Math.max(window.max_duration_ms, duration_ms);
    window.samples.push({ operation_id: trace.operation_id, completed_at: at, duration_ms, frames: [...trace.frames] });
    if (window.count >= 60) this.submitWindow();
  }
}
