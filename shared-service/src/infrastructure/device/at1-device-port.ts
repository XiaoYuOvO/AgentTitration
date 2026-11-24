import { SendAuthorizationMode, FrameKind, ByteWriteOutcome, FrameParseKind, SynchronizationStatus, DeviceTicketStatus, WithdrawStatus } from "../../ports/device.js";
import { NativeOperation, SyncOperation } from "../../../../contracts/src/device.js";
import { WriteStatus, ObservationKind, TransportPhase } from "../../../../contracts/src/journal.js";
import { At1RegistrationCode, DevicePortErrorCode } from "./at1-error-codes.js";
import type { DeviceRejectionCode } from "./at1-error-codes.js";
import type { FrameTarget } from "./at1-frame-handlers.js";
import { receiveDeviceFrame } from "./at1-frame-handlers.js";
import { observeResultBefore, observeResultAfter } from "./at1-result-observers.js";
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
const necessary: ReadonlySet<NativeOperation> = new Set([NativeOperation.Ping, NativeOperation.State, NativeOperation.Result, NativeOperation.Halt, NativeOperation.Disarm]);
const ordinary: ReadonlySet<NativeOperation> = new Set([NativeOperation.Home, NativeOperation.MoveXy, NativeOperation.MoveZ, NativeOperation.PumpMove,
  NativeOperation.CameraMove, NativeOperation.RackMove, NativeOperation.Valve, NativeOperation.Parallel]);

export interface RuntimeDevicePort extends DevicePort {
  submitHeartbeat(operation_id: string, snapshot_refs: SendIntentPayload["snapshot_refs"], trace: (frame: string) => void): DeviceTicket;
}
export function createDevicePort(options: DevicePortOptions): RuntimeDevicePort {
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
  private closing: Promise<void> | null = null;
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
      if (!Number.isInteger(duration) || duration < 1 || duration > MAX_ID) throw new RangeError(DevicePortErrorCode.InvalidTimeout);
    }
    this.unsubscribe = [
      options.transport.onBytes((bytes) => this.receive(bytes)),
      options.transport.onClose((code) => { this.closed = true; this.loseSync(code); }),
    ];
  }

  submit(descriptor: DeviceDescriptor): DeviceTicket {
    return this.enqueue(new DeviceTicketState(descriptor));
  }

  submitHeartbeat(operation_id: string, snapshot_refs: SendIntentPayload["snapshot_refs"], trace: (frame: string) => void): DeviceTicket {
    return this.enqueue(new DeviceTicketState({ operation_id, unit_id: null, command: { operation: NativeOperation.Ping, params: {} },
      correlation: { operation_id }, resources: [], member_effects: [], snapshot_refs, reservation_commit_ids: [], target_operation_id: null }, trace));
  }

  private enqueue(state: DeviceTicketState): DeviceTicket {
    if (this.closed || !this.synced || this.active.size >= 32) {
      state.fail(this.closed ? DevicePortErrorCode.Closed : !this.synced ? DevicePortErrorCode.Unsynced : DevicePortErrorCode.QueueFull);
      return state.ticket;
    }
    if (this.pending && !this.pending.write_started
      && this.options.policy.authorization(this.pending.descriptor.command.operation).mode === SendAuthorizationMode.RestrictedStop) {
      this.reject(this.pending, DevicePortErrorCode.AuthorizationChanged);
    }
    this.active.set(state.ticket.ticket_id, state);
    const operation = state.descriptor.command.operation;
    if (operation === NativeOperation.Halt || operation === NativeOperation.Abort) {
      const index = this.queue.findIndex((item) => ![NativeOperation.Halt, NativeOperation.Abort].includes(item.descriptor.command.operation));
      this.queue.splice(index < 0 ? this.queue.length : index, 0, state);
    } else {
      this.queue.push(state);
    }
    this.schedule();
    return state.ticket;
  }

  withdraw(ticket_id: string): WithdrawStatus {
    const state = this.active.get(ticket_id);
    if (!state) return WithdrawStatus.NotFound;
    if (state.selected) return WithdrawStatus.AlreadySubmitted;
    this.queue.splice(this.queue.indexOf(state), 1);
    this.reject(state, DevicePortErrorCode.Withdrawn);
    return WithdrawStatus.Withdrawn;
  }

  synchronize(): Promise<SynchronizeResult> {
    if (this.closed) return Promise.resolve({ status: SynchronizationStatus.Failed, code: DevicePortErrorCode.Closed });
    this.loseSync(DevicePortErrorCode.Synchronizing, false);
    const challenge = randomBytes(16).toString("hex");
    const revision = this.syncRevision;
    return new Promise((resolve) => {
      const attempt: SyncAttempt = {
        challenge, resolve, timer: setTimeout(() => this.loseSync(DevicePortErrorCode.SyncTimeout), this.syncTimeout),
      };
      this.syncAttempt = attempt;
      this.transportObservation(null, TransportPhase.WriteStarted, SyncOperation.Sync);
      if (this.syncAttempt !== attempt || this.syncRevision !== revision || this.closed) return;
      try {
        const bytes = encodeFrame({ kind: FrameKind.Q, id: 0, code: SyncOperation.Sync, data: challenge }, 4096);
        void this.options.transport.write(bytes).then(
          (result) => {
            if (this.syncRevision !== revision || this.closed) return;
            this.transportObservation(null, result.outcome === ByteWriteOutcome.Written ? TransportPhase.WriteCompleted : TransportPhase.WriteFault, result.code);
            if (result.outcome !== ByteWriteOutcome.Written) this.loseSync(result.code ?? DevicePortErrorCode.SyncWriteFault);
          },
          () => { if (this.syncRevision === revision && !this.closed) this.loseSync(DevicePortErrorCode.SyncWriteFault); },
        );
      } catch {
        this.loseSync(DevicePortErrorCode.SyncWriteFault);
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

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.loseSync(DevicePortErrorCode.Closed);
    for (const unsubscribe of this.unsubscribe) unsubscribe();
    this.listeners.clear();
    this.closing = this.options.transport.close().catch(error => { this.closing = null; throw error; });
    return this.closing;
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
    const operation = state.descriptor.command.operation;
    const authorization = this.options.policy.authorization(operation);
    if ((authorization.mode === SendAuthorizationMode.RestrictedStop && !this.restrictedAllowed(state))
      || (this.lastConfirmed >= MAX_ID - 1024 && this.requiresUnreservedRequestId(operation))) {
      this.reject(state, DevicePortErrorCode.SendNotAuthorized);
      return;
    }
    if (this.lastConfirmed === MAX_ID) {
      this.loseSync(DevicePortErrorCode.RequestIdsExhausted);
      state.fail(DevicePortErrorCode.RequestIdsExhausted);
      this.active.delete(state.ticket.ticket_id);
      return;
    }
    state.selected = true;
    const id = this.lastConfirmed + 1;
    state.id = id;
    state.generation = this.generation;
    this.pending = state;
    this.prepareSend(state, id, authorization);
  }

  private requiresUnreservedRequestId(operation: NativeOperation): boolean {
    return !necessary.has(operation) && operation !== NativeOperation.Abort;
  }

  private prepareSend(state: DeviceTicketState, id: number, authorization: SendAuthorization): void {
    try {
      const descriptor = state.descriptor;
      const data = this.options.registry.encode(descriptor.command);
      const bytes = encodeFrame({ kind: FrameKind.Q, id, code: descriptor.command.operation, data }, 4096);
      if (state.heartbeatTrace && authorization.mode === SendAuthorizationMode.Normal) {
        this.write(state, bytes, authorization);
        return;
      }
      const intent: SendIntentPayload = {
        operation_id: descriptor.operation_id, unit_id: descriptor.unit_id, command: descriptor.command,
        communication_generation: state.generation!, pico_request_id: id,
        frame: Buffer.from(bytes).toString("ascii"), resources: descriptor.resources,
        member_effects: descriptor.member_effects, snapshot_refs: descriptor.snapshot_refs,
        reservation_commit_ids: descriptor.reservation_commit_ids, target_operation_id: descriptor.target_operation_id,
      };
      if (authorization.mode === SendAuthorizationMode.RestrictedStop) {
        this.options.policy.recordUnpersisted(intent);
        this.write(state, bytes, authorization);
      } else {
        void this.options.policy.beforeSend(intent, { ...descriptor.correlation }).then(
          (result) => this.authorized(state, authorization.storage_epoch, bytes, result),
          () => { if (this.current(state)) this.reject(state, DevicePortErrorCode.SendIntentFailed); },
        );
      }
    } catch {
      if (this.current(state)) this.reject(state, DevicePortErrorCode.SendPreparationFailed);
    }
  }

  private authorized(state: DeviceTicketState, epoch: number, bytes: Uint8Array, result: WriteResult): void {
    if (!this.current(state)) return;
    const current = this.options.policy.authorization(state.descriptor.command.operation);
    if (result.status !== WriteStatus.Durable || current.mode !== SendAuthorizationMode.Normal
      || current.storage_epoch !== epoch || result.receipt.storage_epoch !== epoch) {
      this.reject(state, DevicePortErrorCode.SendIntentInvalidated);
      return;
    }
    this.write(state, bytes, current);
  }

  private restrictedAllowed(state: DeviceTicketState): boolean {
    const operation = state.descriptor.command.operation;
    if (!necessary.has(operation)) return false;
    if (operation !== NativeOperation.Disarm) return true;
    if (!this.system || this.system.active_id !== 0 || this.system.active_count !== 0 || this.system.active_control_id !== 0) return false;
    return ![...this.records.values()].some((item) => !item.finished && item.write_started
      && (ordinary.has(item.descriptor.command.operation) || [NativeOperation.Abort, NativeOperation.Halt].includes(item.descriptor.command.operation)));
  }

  private current(state: DeviceTicketState): boolean {
    return !this.closed && this.synced && this.pending === state && !state.finished && state.generation === this.generation;
  }

  private write(state: DeviceTicketState, bytes: Uint8Array, authorization: SendAuthorization): void {
    if (!this.current(state)) return;
    this.records.set(state.id!, state);
    this.pruneRecords();
    state.ackTimer = setTimeout(() => { if (this.current(state)) this.loseSync(DevicePortErrorCode.AckTimeout); }, this.ackTimeout);
    state.terminalTimer = setTimeout(() => {
      if (!state.finished && state.generation === this.generation) this.loseSync(DevicePortErrorCode.TerminalTimeout);
    }, this.terminalTimeout);
    this.transportObservation(state, TransportPhase.WriteStarted, null);
    if (!this.current(state)) return;
    const current = this.options.policy.authorization(state.descriptor.command.operation);
    if (current.mode !== authorization.mode || current.storage_epoch !== authorization.storage_epoch
      || (current.mode === SendAuthorizationMode.RestrictedStop && !this.restrictedAllowed(state))) {
      this.reject(state, DevicePortErrorCode.AuthorizationChanged);
      return;
    }
    state.write_started = true;
    state.heartbeatTrace?.(Buffer.from(bytes).toString("ascii"));
    try {
      void this.options.transport.write(bytes).then(
        (result) => this.written(state, result),
        () => this.written(state, { outcome: ByteWriteOutcome.PossiblyWritten, bytes_written: null, code: DevicePortErrorCode.WriteFault }),
      );
    } catch {
      this.written(state, { outcome: ByteWriteOutcome.PossiblyWritten, bytes_written: null, code: DevicePortErrorCode.WriteFault });
    }
  }

  private written(state: DeviceTicketState, result: ByteWriteResult): void {
    this.transportObservation(state, result.outcome === ByteWriteOutcome.Written ? TransportPhase.WriteCompleted : TransportPhase.WriteFault, result.code);
    if (state.generation !== this.generation || !this.synced) return;
    if (result.outcome === ByteWriteOutcome.NotWritten && !state.registered && !state.finished) state.write_started = false;
    if (result.outcome !== ByteWriteOutcome.Written) this.loseSync(result.code ?? DevicePortErrorCode.WriteFault);
  }

  private receive(bytes: Uint8Array): void {
    if (this.closed) return;
    const target: FrameTarget = { synchronize: (frame: WireFrame) => this.confirmSynchronization(frame),
      acknowledge: (frame: WireFrame) => this.acknowledge(frame), result: (frame: WireFrame) => this.result(frame),
      fail: (code) => this.loseSync(code) };
    for (const parsed of this.decoder.push(bytes, (frame, raw) => {
      this.records.get(frame.id)?.heartbeatTrace?.(Buffer.from(raw).toString("ascii") + "\n");
    })) {
      if (parsed.kind === FrameParseKind.Error) { this.loseSync(parsed.code); continue; }
      receiveDeviceFrame(parsed.frame, target);
    }
  }

  private confirmSynchronization(frame: WireFrame): void {
    const attempt = this.syncAttempt;
    if (!attempt) return;
    const snapshot = decodeSyncResult(frame, attempt.challenge);
    if (!snapshot) return;
    clearTimeout(attempt.timer);
    this.syncAttempt = null;
    this.lastConfirmed = snapshot.last_received_id;
    this.generation = randomUUID();
    this.synced = true;
    attempt.resolve({ status: SynchronizationStatus.Synchronized, communication_generation: this.generation, snapshot });
    this.schedule();
  }

  private acknowledge(frame: WireFrame): void {
    if (!this.synced) return;
    const state = this.pending;
    if (state && state.write_started && state.id === frame.id && state.generation === this.generation
      && frame.code === At1RegistrationCode.Registered && frame.data === "-") {
      this.lastConfirmed = frame.id;
      state.acknowledge();
      this.pending = null;
      this.schedule();
    } else {
      this.loseSync(DevicePortErrorCode.UnexpectedAck);
    }
  }

  private result(frame: WireFrame): void {
    const state = this.records.get(frame.id);
    if (!state) { if (this.synced) this.loseSync(DevicePortErrorCode.UnassociatedResult); return; }
    const decoded = decodeNativeCommandResult(state.descriptor.command, frame);
    if (!decoded.ok) { this.loseSync(decoded.code); return; }
    const result = decoded.result;
    this.emit(state, { kind: ObservationKind.Terminal, result });
    const target = { command: state.descriptor.command, emit: (observation: DeviceObservation) => this.emit(state, observation),
      rememberSystem: (snapshot: SystemState) => { this.system = Object.freeze(snapshot); } };
    observeResultBefore(result, target);
    const generation = state.generation;
    if (state.finished || generation === null || generation !== this.generation || !this.synced) return;
    if (!state.registered) { this.loseSync(DevicePortErrorCode.ResultBeforeAck); return; }
    observeResultAfter(result, target);
    state.finish({ status: DeviceTicketStatus.Terminal, operation_id: state.descriptor.operation_id,
      pico_request_id: frame.id, communication_generation: generation, result });
    this.active.delete(state.ticket.ticket_id);
  }

  private reject(state: DeviceTicketState, code: DeviceRejectionCode): void {
    state.fail(code);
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
      this.syncAttempt.resolve({ status: SynchronizationStatus.Failed, code });
      this.syncAttempt = null;
    }
    for (const state of this.active.values()) state.fail(code);
    this.active.clear();
    this.queue.length = 0;
    this.pending = null;
    if (notify) this.transportObservation(null, TransportPhase.WriteFault, code);
  }

  private transportObservation(state: DeviceTicketState | null, phase: TransportPhase, code: string | null): void {
    this.emit(state, { kind: ObservationKind.Transport, phase, code });
  }

  private emit(state: DeviceTicketState | null, observation: DeviceObservation): void {
    const evidence: DeviceEvidence = {
      operation_id: state?.descriptor.operation_id ?? null,
      communication_generation: this.generation,
      originating_communication_generation: state?.generation ?? null,
      pico_request_id: state?.id ?? null, observed_at: new Date(this.now()).toISOString(), observation,
    };
    if (this.options.policy.authorization(state?.descriptor.command.operation).mode === SendAuthorizationMode.RestrictedStop) {
      this.options.policy.recordUnpersisted(evidence);
    }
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
