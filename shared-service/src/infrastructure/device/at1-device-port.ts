import { randomBytes, randomUUID } from "node:crypto";
import type { SystemState } from "../../../../contracts/src/device-results.js";
import type { DeviceObservation, SendIntentPayload, WriteResult } from "../../../../contracts/src/journal.js";
import type {
  ByteTransport, ByteWriteResult, DeviceDescriptor, DeviceEvidence, DevicePort, DeviceSendPolicy,
  DeviceTicket, SendAuthorization, SynchronizeResult, Unsubscribe, WireFrame,
} from "../../ports/device.js";
import { DeviceTicketState } from "./device-ticket-state.js";
import { encodeFrame, FrameDecoder } from "./framing.js";
import type { NativeCommandRegistry } from "./native-command.js";
import { decodeNativeCommandResult } from "./native-result.js";
import { decodeSyncResult } from "./sync-result.js";

export type DevicePortOptions = Readonly<{
  transport: ByteTransport; registry: NativeCommandRegistry; policy: DeviceSendPolicy;
  now?: () => number; ack_timeout_ms?: number; sync_timeout_ms?: number; terminal_timeout_ms?: number;
}>;
type SyncAttempt = {
  challenge: string; resolve: (value: SynchronizeResult) => void; timer: ReturnType<typeof setTimeout>;
};
const MAX_ID = 2_147_483_647;
const necessary = new Set(["PING", "STATE", "RESULT", "HALT", "DISARM"]);
const ordinary = new Set(["HOME", "MXY", "MZ", "PMOVE", "CMOVE", "RMOVE", "VALVE", "PAR"]);

export function createDevicePort(options: DevicePortOptions): DevicePort {
  return new At1DevicePort(options);
}

class At1DevicePort implements DevicePort {
  private readonly decoder = new FrameDecoder(4096);
  private readonly active = new Map<string, DeviceTicketState>();
  private readonly records = new Map<number, DeviceTicketState>();
  private readonly queue: DeviceTicketState[] = [];
  private readonly listeners = new Set<(evidence: DeviceEvidence) => void>();
  private readonly unsubscribe: readonly Unsubscribe[];
  private readonly now: () => number;
  private readonly ackTimeout: number;
  private readonly syncTimeout: number;
  private readonly terminalTimeout: number;
  private generation: string | null = null;
  private system: SystemState | null = null;
  private synced = false;
  private closed = false;
  private disposed = false;
  private lastConfirmed = 0;
  private pending: DeviceTicketState | null = null;
  private syncAttempt: SyncAttempt | null = null;
  private scheduled = false;
  private syncRevision = 0;

  constructor(private readonly options: DevicePortOptions) {
    this.now = options.now ?? Date.now;
    this.ackTimeout = options.ack_timeout_ms ?? 250;
    this.syncTimeout = options.sync_timeout_ms ?? 1000;
    this.terminalTimeout = options.terminal_timeout_ms ?? 61_000;
    for (const duration of [this.ackTimeout, this.syncTimeout, this.terminalTimeout]) {
      if (!Number.isInteger(duration) || duration < 1 || duration > MAX_ID) throw new RangeError("INVALID_TIMEOUT");
    }
    this.unsubscribe = [
      options.transport.onBytes((bytes) => this.receive(bytes)),
      options.transport.onClose((code) => { this.closed = true; this.loseSync(code); }),
    ];
  }

  submit(descriptor: DeviceDescriptor): DeviceTicket {
    const state = new DeviceTicketState(descriptor);
    if (this.closed || !this.synced || this.active.size >= 32) {
      state.freeze(this.closed ? "CLOSED" : !this.synced ? "UNSYNCED" : "QUEUE_FULL");
      return state.ticket;
    }
    if (this.pending && !this.pending.write_started && this.options.policy.authorization().mode === "restricted_stop") {
      this.reject(this.pending, "AUTHORIZATION_CHANGED");
    }
    this.active.set(state.ticket.ticket_id, state);
    const operation = state.descriptor.command.operation;
    if (operation === "HALT" || operation === "ABORT") {
      const index = this.queue.findIndex((item) => !["HALT", "ABORT"].includes(item.descriptor.command.operation));
      this.queue.splice(index < 0 ? this.queue.length : index, 0, state);
    } else {
      this.queue.push(state);
    }
    this.schedule();
    return state.ticket;
  }

  withdraw(ticket_id: string): "withdrawn" | "already_submitted" | "not_found" {
    const state = this.active.get(ticket_id);
    if (!state) return "not_found";
    if (state.selected) return "already_submitted";
    this.queue.splice(this.queue.indexOf(state), 1);
    this.reject(state, "WITHDRAWN");
    return "withdrawn";
  }

  synchronize(): Promise<SynchronizeResult> {
    if (this.closed) return Promise.resolve({ status: "failed", code: "CLOSED" });
    this.loseSync("SYNCHRONIZING", false);
    const challenge = randomBytes(16).toString("hex");
    const revision = this.syncRevision;
    return new Promise((resolve) => {
      const attempt: SyncAttempt = {
        challenge, resolve, timer: setTimeout(() => this.loseSync("SYNC_TIMEOUT"), this.syncTimeout),
      };
      this.syncAttempt = attempt;
      this.transportObservation(null, "write_started", "SYNC");
      if (this.syncAttempt !== attempt || this.syncRevision !== revision || this.closed) return;
      try {
        const bytes = encodeFrame({ kind: "Q", id: 0, code: "SYNC", data: challenge }, 4096);
        void this.options.transport.write(bytes).then(
          (result) => {
            if (this.syncRevision !== revision || this.closed) return;
            this.transportObservation(null, result.outcome === "written" ? "write_completed" : "write_fault", result.code);
            if (result.outcome !== "written") this.loseSync(result.code ?? "SYNC_WRITE_FAULT");
          },
          () => { if (this.syncRevision === revision && !this.closed) this.loseSync("SYNC_WRITE_FAULT"); },
        );
      } catch {
        this.loseSync("SYNC_WRITE_FAULT");
      }
    });
  }

  snapshot(): Readonly<{ communication_generation: string | null; system: SystemState | null }> {
    return { communication_generation: this.generation, system: structuredClone(this.system) };
  }

  observe(listener: (evidence: DeviceEvidence) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async close(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.closed = true;
    this.loseSync("CLOSED");
    for (const unsubscribe of this.unsubscribe) unsubscribe();
    this.listeners.clear();
    await this.options.transport.close();
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.pump();
    });
  }

  private pump(): void {
    if (this.closed || !this.synced || this.pending) return;
    const state = this.queue.shift();
    if (!state) return;
    const authorization = this.options.policy.authorization();
    if ((authorization.mode === "restricted_stop" && !this.restrictedAllowed(state))
      || (this.lastConfirmed >= MAX_ID - 1024 && !necessary.has(state.descriptor.command.operation)
        && state.descriptor.command.operation !== "ABORT")) {
      this.reject(state, "SEND_NOT_AUTHORIZED");
      return;
    }
    if (this.lastConfirmed === MAX_ID) {
      this.loseSync("REQUEST_IDS_EXHAUSTED");
      state.freeze("REQUEST_IDS_EXHAUSTED");
      this.active.delete(state.ticket.ticket_id);
      return;
    }
    state.selected = true;
    state.id = this.lastConfirmed + 1;
    state.generation = this.generation;
    this.pending = state;
    let bytes: Uint8Array;
    let intent: SendIntentPayload;
    try {
      const data = this.options.registry.encode(state.descriptor.command);
      bytes = encodeFrame({ kind: "Q", id: state.id, code: state.descriptor.command.operation, data }, 4096);
      const descriptor = state.descriptor;
      intent = {
        operation_id: descriptor.operation_id, unit_id: descriptor.unit_id, command: descriptor.command,
        communication_generation: state.generation!, pico_request_id: state.id,
        frame: Buffer.from(bytes).toString("ascii"), resources: descriptor.resources,
        member_effects: descriptor.member_effects, snapshot_refs: descriptor.snapshot_refs,
        reservation_commit_ids: descriptor.reservation_commit_ids, target_operation_id: descriptor.target_operation_id,
      };
      if (authorization.mode === "restricted_stop") {
        this.options.policy.recordUnpersisted(structuredClone(intent));
        if (this.current(state) && this.options.policy.authorization().mode === "restricted_stop"
          && this.options.policy.authorization().storage_epoch === authorization.storage_epoch && this.restrictedAllowed(state)) {
          this.write(state, bytes, authorization);
        } else {
          this.reject(state, "AUTHORIZATION_CHANGED");
        }
      } else {
        void this.options.policy.beforeSend(structuredClone(intent), structuredClone(state.descriptor.correlation)).then(
          (result) => this.authorized(state, authorization.storage_epoch, bytes, result),
          () => { if (this.current(state)) this.reject(state, "SEND_INTENT_FAILED"); },
        );
      }
    } catch {
      if (this.current(state)) this.reject(state, "SEND_PREPARATION_FAILED");
    }
  }

  private authorized(state: DeviceTicketState, epoch: number, bytes: Uint8Array, result: WriteResult): void {
    if (!this.current(state)) return;
    const current = this.options.policy.authorization();
    if (result.status !== "durable" || current.mode !== "normal"
      || current.storage_epoch !== epoch || result.receipt.storage_epoch !== epoch) {
      this.reject(state, "SEND_INTENT_INVALIDATED");
      return;
    }
    this.write(state, bytes, current);
  }

  private restrictedAllowed(state: DeviceTicketState): boolean {
    const operation = state.descriptor.command.operation;
    if (!necessary.has(operation)) return false;
    if (operation !== "DISARM") return true;
    if (!this.system || this.system.active_id !== 0 || this.system.active_count !== 0 || this.system.active_control_id !== 0) return false;
    return ![...this.records.values()].some((item) => !item.finished && item.write_started
      && (ordinary.has(item.descriptor.command.operation) || ["ABORT", "HALT"].includes(item.descriptor.command.operation)));
  }

  private current(state: DeviceTicketState): boolean {
    return !this.closed && this.synced && this.pending === state && !state.finished && state.generation === this.generation;
  }

  private write(state: DeviceTicketState, bytes: Uint8Array, authorization: SendAuthorization): void {
    if (!this.current(state)) return;
    this.records.set(state.id!, state);
    this.pruneRecords();
    state.ackTimer = setTimeout(() => { if (this.current(state)) this.loseSync("ACK_TIMEOUT"); }, this.ackTimeout);
    state.terminalTimer = setTimeout(() => {
      if (!state.finished && state.generation === this.generation) this.loseSync("TERMINAL_TIMEOUT");
    }, this.terminalTimeout);
    this.transportObservation(state, "write_started", null);
    if (!this.current(state)) return;
    const current = this.options.policy.authorization();
    if (current.mode !== authorization.mode || current.storage_epoch !== authorization.storage_epoch) {
      this.reject(state, "AUTHORIZATION_CHANGED");
      return;
    }
    state.write_started = true;
    try {
      void this.options.transport.write(bytes).then(
        (result) => this.written(state, result),
        () => this.written(state, { outcome: "possibly_written", bytes_written: null, code: "WRITE_FAULT" }),
      );
    } catch {
      this.written(state, { outcome: "possibly_written", bytes_written: null, code: "WRITE_FAULT" });
    }
  }

  private written(state: DeviceTicketState, result: ByteWriteResult): void {
    this.transportObservation(state, result.outcome === "written" ? "write_completed" : "write_fault", result.code);
    if (state.generation !== this.generation || !this.synced) return;
    if (result.outcome === "not_written" && !state.registered && !state.finished) state.write_started = false;
    if (result.outcome !== "written") this.loseSync(result.code ?? "WRITE_FAULT");
  }

  private receive(bytes: Uint8Array): void {
    if (this.closed) return;
    for (const parsed of this.decoder.push(bytes)) {
      if (parsed.kind === "error") { this.loseSync(parsed.code); continue; }
      const frame = parsed.frame;
      if (frame.kind === "R" && frame.id === 0) {
        const attempt = this.syncAttempt;
        if (!attempt) continue;
        const snapshot = decodeSyncResult(frame, attempt.challenge);
        if (!snapshot) continue;
        clearTimeout(attempt.timer);
        this.syncAttempt = null;
        this.lastConfirmed = snapshot.last_received_id;
        this.generation = randomUUID();
        this.synced = true;
        attempt.resolve({ status: "synchronized", communication_generation: this.generation, snapshot });
        this.schedule();
      } else if (frame.kind === "A") {
        this.acknowledge(frame);
      } else if (frame.kind === "R") {
        this.result(frame);
      } else if (frame.kind === "E" && frame.code === "ERROR") {
        this.loseSync("PROTOCOL_ERROR");
      }
    }
  }

  private acknowledge(frame: WireFrame): void {
    if (!this.synced) return;
    const state = this.pending;
    if (state && state.write_started && state.id === frame.id && state.generation === this.generation
      && frame.code === "REGISTERED" && frame.data === "-") {
      this.lastConfirmed = frame.id;
      state.acknowledge();
      this.pending = null;
      this.schedule();
    } else {
      this.loseSync("UNEXPECTED_ACK");
    }
  }

  private result(frame: WireFrame): void {
    const state = this.records.get(frame.id);
    if (!state) { if (this.synced) this.loseSync("UNASSOCIATED_RESULT"); return; }
    const decoded = decodeNativeCommandResult(state.descriptor.command, frame);
    if (!decoded.ok) { this.loseSync(decoded.code); return; }
    const result = decoded.result;
    this.emit(state, { kind: "terminal", result });
    if (result.operation === "PAR" && result.result_code !== "REJECTED") {
      for (const member of result.payload.members) this.emit(state, { kind: "member", member });
    }
    const generation = state.generation;
    if (state.finished || generation === null || generation !== this.generation || !this.synced) return;
    if (!state.registered) { this.loseSync("RESULT_BEFORE_ACK"); return; }
    if (result.operation === "STATE" && result.result_code === "OK") {
      const command = state.descriptor.command;
      if (command.operation === "STATE" && command.params.resource === "SYSTEM" && "armed" in result.payload) {
        this.system = structuredClone(result.payload);
        this.emit(state, { kind: "system_state", state: result.payload });
      } else if (command.operation === "STATE" && "resource_version" in result.payload) {
        this.emit(state, { kind: "resource_state", resource: command.params.resource, state: result.payload });
      }
    }
    state.finish({ status: "terminal", operation_id: state.descriptor.operation_id,
      pico_request_id: frame.id, communication_generation: generation, result });
    this.active.delete(state.ticket.ticket_id);
  }

  private reject(state: DeviceTicketState, code: string): void {
    state.freeze(code);
    this.active.delete(state.ticket.ticket_id);
    if (this.pending === state) this.pending = null;
    this.schedule();
  }

  private loseSync(code: string, notify = true): void {
    this.syncRevision += 1;
    this.synced = false;
    this.generation = null;
    this.system = null;
    if (this.syncAttempt) {
      clearTimeout(this.syncAttempt.timer);
      this.syncAttempt.resolve({ status: "failed", code });
      this.syncAttempt = null;
    }
    for (const state of this.active.values()) state.freeze(code);
    this.active.clear();
    this.queue.length = 0;
    this.pending = null;
    if (notify) this.transportObservation(null, "write_fault", code);
  }

  private transportObservation(state: DeviceTicketState | null, phase: "write_started" | "write_completed" | "write_fault", code: string | null): void {
    this.emit(state, { kind: "transport", phase, code });
  }

  private emit(state: DeviceTicketState | null, observation: DeviceObservation): void {
    const evidence: DeviceEvidence = {
      operation_id: state?.descriptor.operation_id ?? null,
      communication_generation: this.generation,
      originating_communication_generation: state?.generation ?? null,
      pico_request_id: state?.id ?? null, observed_at: new Date(this.now()).toISOString(), observation,
    };
    if (this.options.policy.authorization().mode === "restricted_stop") this.options.policy.recordUnpersisted(structuredClone(evidence));
    for (const listener of this.listeners) listener(structuredClone(evidence));
  }

  private pruneRecords(): void {
    if (this.records.size <= 64) return;
    for (const [id, state] of this.records) {
      if (state.finished) this.records.delete(id);
      if (this.records.size <= 64) break;
    }
  }
}
