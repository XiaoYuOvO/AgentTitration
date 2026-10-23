import type { NativeCommandDescription, StateResource } from "../../../contracts/src/device.js";
import type { NativeResult, SyncPayload, SystemState } from "../../../contracts/src/device-results.js";
import type { Correlation, DeviceObservation, SavedDeviceObservationResult, SendIntentPayload, WriteResult } from "../../../contracts/src/journal.js";

export type Unsubscribe = () => void;
export type ByteWriteResult = Readonly<{
  outcome: "written" | "not_written" | "possibly_written";
  bytes_written: number | null;
  code: string | null;
}>;
export interface ByteTransport {
  write(bytes: Uint8Array): Promise<ByteWriteResult>;
  onBytes(listener: (bytes: Uint8Array) => void): Unsubscribe;
  onClose(listener: (code: string) => void): Unsubscribe;
  close(): Promise<void>;
}
export type WireFrame = Readonly<{ kind: "Q" | "A" | "R" | "E"; id: number; code: string; data: string }>;
export type FrameParseResult =
  | Readonly<{ kind: "frame"; frame: WireFrame }>
  | Readonly<{ kind: "error"; code: "BAD_FRAME" | "BAD_CRC" | "FRAME_TOO_LONG"; received_id: number | null }>;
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
  status: "registered"; operation_id: string; pico_request_id: number; communication_generation: string;
}>;
export type TransportUncertainty = Readonly<{
  status: "not_submitted" | "possibly_submitted";
  operation_id: string; pico_request_id: number | null; communication_generation: string | null; code: string;
}>;
export type DeviceTerminal =
  | Readonly<{ status: "terminal"; operation_id: string; pico_request_id: number; communication_generation: string; result: NativeResult }>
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
  | Readonly<{ status: "synchronized"; communication_generation: string; snapshot: SyncPayload }>
  | Readonly<{ status: "failed"; code: string }>;
export interface DevicePort {
  submit(descriptor: DeviceDescriptor): DeviceTicket;
  withdraw(ticket_id: string): "withdrawn" | "already_submitted" | "not_found";
  synchronize(): Promise<SynchronizeResult>;
  snapshot(): Readonly<{ communication_generation: string | null; system: SystemState | null }>;
  observe(listener: (evidence: DeviceEvidence) => void): Unsubscribe;
  close(): Promise<void>;
}
export type SendAuthorization = Readonly<{
  mode: "normal" | "restricted_stop";
  storage_epoch: number;
}>;
export interface DeviceFactRecorder {
  recordRegistered(registered: Registered, correlation: Correlation): Promise<WriteResult>;
  recordObservation(evidence: DeviceEvidence, correlation: Correlation): Promise<SavedDeviceObservationResult>;
}
export interface DeviceSendPolicy {
  authorization(): SendAuthorization;
  beforeSend(intent: SendIntentPayload, correlation: Correlation): Promise<WriteResult>;
  recordUnpersisted(evidence: DeviceEvidence | SendIntentPayload): void;
}
