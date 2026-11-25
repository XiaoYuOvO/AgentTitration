export enum SendAuthorizationMode {
  Normal = "normal",
  RestrictedStop = "restricted_stop",
}
export enum WithdrawStatus {
  Withdrawn = "withdrawn",
  AlreadySubmitted = "already_submitted",
  NotFound = "not_found",
}
export enum SynchronizationStatus {
  Synchronized = "synchronized",
  Failed = "failed",
}
export enum DeviceTicketStatus {
  Registered = "registered",
  Terminal = "terminal",
  NotSubmitted = "not_submitted",
  PossiblySubmitted = "possibly_submitted",
}
export enum FrameParseKind {
  Frame = "frame",
  Error = "error",
}
export enum FrameParseError {
  BadFrame = "BAD_FRAME",
  BadCrc = "BAD_CRC",
  FrameTooLong = "FRAME_TOO_LONG",
}
export enum FrameKind {
  Q = "Q",
  A = "A",
  R = "R",
  E = "E",
}
export enum ByteWriteOutcome {
  Written = "written",
  NotWritten = "not_written",
  PossiblyWritten = "possibly_written",
}
import type { NativeCommandDescription, NativeOperation, StateResource } from "../../../contracts/src/device.js";
import type { NativeResult, SyncPayload, SystemState } from "../../../contracts/src/device-results.js";
import type { Correlation, DeviceObservation, FactDraft, SavedDeviceFact, SavedDeviceObservationResult, SendIntentPayload, WriteResult, WriteStatus } from "../../../contracts/src/journal.js";

export type Unsubscribe = () => void;
export type ByteWriteResult = Readonly<{
  outcome: ByteWriteOutcome;
  bytes_written: number | null;
  code: string | null;
}>;
export interface ByteTransport {
  write(bytes: Uint8Array): Promise<ByteWriteResult>;
  onBytes(listener: (bytes: Uint8Array) => void): Unsubscribe;
  onClose(listener: (code: string) => void): Unsubscribe;
  close(): Promise<void>;
}
export type WireFrame = Readonly<{ kind: FrameKind; id: number; code: string; data: string }>;
export type FrameParseResult =
  | Readonly<{ kind: FrameParseKind.Frame; frame: WireFrame }>
  | Readonly<{ kind: FrameParseKind.Error; code: FrameParseError; received_id: number | null }>;
export type DeviceDescriptor = Readonly<{
  operation_id: string;
  unit_id: string | null;
  command: NativeCommandDescription;
  correlation: Correlation;
  resources: readonly StateResource[];
  member_effects: SendIntentPayload["member_effects"];
  snapshot_refs: SendIntentPayload["snapshot_refs"];
  reservation_commit_ids: readonly string[];
  target_operation_id: string | null;
}>;
export type Registered = Readonly<{
  status: DeviceTicketStatus.Registered; operation_id: string; pico_request_id: number; communication_generation: string;
}>;
export type TransportUncertainty = Readonly<{
  status: DeviceTicketStatus.NotSubmitted | DeviceTicketStatus.PossiblySubmitted;
  operation_id: string; pico_request_id: number | null; communication_generation: string | null; code: string;
}>;
export type DeviceTerminal =
  | Readonly<{ status: DeviceTicketStatus.Terminal; operation_id: string; pico_request_id: number; communication_generation: string; result: NativeResult }>
  | TransportUncertainty;
export type DeviceTicket = Readonly<{
  ticket_id: string;
  operation_id: string;
  registered: Promise<Registered | TransportUncertainty>;
  terminal: Promise<DeviceTerminal>;
}>;
export type DeviceEvidence = Readonly<{
  operation_id: string | null;
  communication_generation: string | null;
  originating_communication_generation: string | null;
  pico_request_id: number | null;
  observed_at: string;
  observation: DeviceObservation;
}>;
export type SynchronizeResult =
  | Readonly<{ status: SynchronizationStatus.Synchronized; communication_generation: string; snapshot: SyncPayload }>
  | Readonly<{ status: SynchronizationStatus.Failed; code: string }>;
export interface DevicePort {
  submit(descriptor: DeviceDescriptor): DeviceTicket;
  withdraw(ticket_id: string): WithdrawStatus;
  synchronize(): Promise<SynchronizeResult>;
  snapshot(): Readonly<{ communication_generation: string | null; system: SystemState | null }>;
  observe(listener: (evidence: DeviceEvidence) => void): Unsubscribe;
  close(): Promise<void>;
}
export type SendAuthorization = Readonly<{
  mode: SendAuthorizationMode;
  storage_epoch: number;
}>;
export type PreparedDeviceObservation = Readonly<{
  draft: FactDraft;
  payload: Omit<SavedDeviceFact, "event_id">;
}>;
export type PreparedObservationResult =
  | Readonly<{ prepared: true; observation: PreparedDeviceObservation }>
  | Readonly<{ prepared: false; failure: Exclude<WriteResult, { status: WriteStatus.Durable }> }>;
export interface DeviceFactRecorder {
  recordRegistered(registered: Registered, correlation: Correlation): Promise<WriteResult>;
  recordObservation(evidence: DeviceEvidence, correlation: Correlation): Promise<SavedDeviceObservationResult>;
  prepareObservation?(evidence: DeviceEvidence, correlation: Correlation): PreparedObservationResult;
  recordObservationWriteFailure?(failure: Exclude<WriteResult, { status: WriteStatus.Durable }>, drafts: readonly FactDraft[]): void;
}
export interface DeviceSendPolicy {
  authorization(operation?: NativeOperation): SendAuthorization;
  beforeSend(intent: SendIntentPayload, correlation: Correlation): Promise<WriteResult>;
  recordUnpersisted(evidence: DeviceEvidence | SendIntentPayload): void;
}
