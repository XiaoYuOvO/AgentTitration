import { JournalEventType } from "./journal-schema.js";
export enum WriteStatus {
  StorageFault = "storage_fault",
  Durable = "durable",
  Rejected = "rejected",
  AlreadyCommitted = "already_committed",
}
export enum WriteRejectionCode {
  Validation = "validation",
  VersionConflict = "version_conflict",
  IdentityConflict = "identity_conflict",
}
export enum WriteOutcome {
  NotStarted = "not_started",
  Uncertain = "uncertain",
}
export enum ObservationKind {
  Terminal = "terminal",
  Member = "member",
  SystemState = "system_state",
  ResourceState = "resource_state",
  Transport = "transport",
}
export enum TransportPhase {
  WriteStarted = "write_started",
  WriteCompleted = "write_completed",
  WriteFault = "write_fault",
}
export enum SavedObservationStatus {
  Saved = "saved",
}
import type { Static } from "@sinclair/typebox";
import type { DeepReadonly } from "./common.js";
import type { StateResource } from "./device.js";
import type { CorrelationSchema, FactIdentitySchema, MemberEffectSchema, SendIntentPayloadSchema } from "./journal-schema.js";
import type { MemberResult, NativeResult, ResourceState, SystemState } from "./device-results.js";
import type { JsonObject, JsonValue } from "./runtime.js";
import type { PumpContextErrorCode, SegmentValidationPhase, TitrationSegmentErrorCode } from "./segment-validation.js";

export type Correlation = Static<typeof CorrelationSchema>;
export type DurableReceipt = Readonly<{
  event_id: string; record_seq: number; record_hash: string; segment_id: string; storage_epoch: number;
}>;
export type StorageFault = Readonly<{
  status: WriteStatus.StorageFault;
  phase: string; code: string; write_outcome: WriteOutcome.NotStarted | WriteOutcome.Uncertain;
  attempted_event_id: string | null;
  last_durable_boundary: DurableReceipt | null;
  storage_epoch: number;
}>;
export type WriteResult =
  | Readonly<{ status: WriteStatus.Durable; receipt: DurableReceipt }>
  | Readonly<{ status: WriteStatus.Rejected; code: WriteRejectionCode.Validation | WriteRejectionCode.VersionConflict | WriteRejectionCode.IdentityConflict; message: string;
    phase?: SegmentValidationPhase; validation_code?: PumpContextErrorCode | TitrationSegmentErrorCode }>
  | StorageFault;
export type CommitResult = WriteResult | Readonly<{
  status: WriteStatus.AlreadyCommitted; commit_id: string; receipt: DurableReceipt;
}>;
export type FactIdentity = Static<typeof FactIdentitySchema>;
export type MemberEffect = Static<typeof MemberEffectSchema>;
export type SendIntentPayload = DeepReadonly<Static<typeof SendIntentPayloadSchema>>;
export type DeviceObservation =
  | Readonly<{ kind: ObservationKind.Terminal; result: NativeResult }>
  | Readonly<{ kind: ObservationKind.Member; member: MemberResult }>
  | Readonly<{ kind: ObservationKind.SystemState; state: SystemState }>
  | Readonly<{ kind: ObservationKind.ResourceState; resource: StateResource; state: ResourceState }>
  | Readonly<{ kind: ObservationKind.Transport; phase: TransportPhase.WriteStarted | TransportPhase.WriteCompleted | TransportPhase.WriteFault; code: string | null }>;
export type SavedDeviceFact = DeepReadonly<FactIdentity & { event_id: string; observation: DeviceObservation }>;
export type SavedDeviceObservationResult = Readonly<{ status: SavedObservationStatus.Saved; fact: SavedDeviceFact; receipt: DurableReceipt }>
  | Exclude<WriteResult, { status: WriteStatus.Durable }>;
export type FactDraft =
  | Readonly<{ event_type: JournalEventType.SendIntent; correlation: Correlation; payload: SendIntentPayload }>
  | Readonly<{ event_type: JournalEventType.ProtocolRegistered; correlation: Correlation; payload: FactIdentity }>
  | Readonly<{ event_type: JournalEventType.DeviceObservation; correlation: Correlation; payload: FactIdentity & { observation: DeviceObservation } }>;
export type JournalRecord<D extends { event_type: string; correlation: Correlation; payload: object }> = Readonly<{
  schema_version: 1; record_seq: number; event_id: string; recorded_at: string;
  service_instance_id: string; segment_id: string; prev_record_hash: string; record_hash: string;
}> & D;
export type StoredEntity<K extends string, V extends JsonValue> = Readonly<{
  entity_kind: K; entity_id: string; version: number; value: V;
}>;
export type EntityChange<E extends { entity_kind: string; entity_id: string; version: number }> =
  E extends { entity_kind: string; entity_id: string; version: number }
    ? Readonly<{ entity_kind: E["entity_kind"]; entity_id: string; expected_version: number; replacement: E }>
    : never;
export type BusinessEventType =
  | JournalEventType.FieldHandover | JournalEventType.FieldInitialized | JournalEventType.SimulationInitialized | JournalEventType.TaskAccepted | JournalEventType.TaskControlCommitted | JournalEventType.EffectCommitted
  | JournalEventType.VisionContextCommitted | JournalEventType.VisionConclusionCommitted | JournalEventType.BudgetRevisionCommitted
  | JournalEventType.VisionProjectCommitted | JournalEventType.VisionResultCommitted | JournalEventType.ReconciliationCommitted
  | JournalEventType.RecoveryCommitted | JournalEventType.DeviceStateCommitted | JournalEventType.TaskPositionRefreshed | JournalEventType.WaterLifecycleCommitted | JournalEventType.ShakeLifecycleCommitted | JournalEventType.AddLifecycleCommitted | JournalEventType.DropwiseLifecycleCommitted | JournalEventType.TitrationLifecycleCommitted | JournalEventType.StartupLifecycleCommitted | JournalEventType.SimulationLiquidReset;
export type BusinessCommitDraft<E extends { entity_kind: string; entity_id: string; version: number }, P extends JsonObject> = Readonly<{
  event_type: BusinessEventType; correlation: Correlation;
  commit_id: string; input_event_ids: readonly string[]; settlement_keys: readonly string[];
  changes: readonly EntityChange<E>[]; payload: P;
}>;
