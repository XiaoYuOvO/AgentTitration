import type { Static } from "@sinclair/typebox";
import type { DeepReadonly } from "./common.js";
import type { StateResource } from "./device.js";
import type { CorrelationSchema, FactIdentitySchema, MemberEffectSchema, SendIntentPayloadSchema } from "./journal-schema.js";
import type { MemberResult, NativeResult, ResourceState, SystemState } from "./device-results.js";
import type { JsonObject, JsonValue } from "./runtime.js";

export type Correlation = Static<typeof CorrelationSchema>;
export type DurableReceipt = Readonly<{
  event_id: string; record_seq: number; record_hash: string; segment_id: string; storage_epoch: number;
}>;
export type StorageFault = Readonly<{
  status: "storage_fault";
  phase: string; code: string; write_outcome: "not_started" | "uncertain";
  attempted_event_id: string | null;
  last_durable_boundary: DurableReceipt | null;
  storage_epoch: number;
}>;
export type WriteResult =
  | Readonly<{ status: "durable"; receipt: DurableReceipt }>
  | Readonly<{ status: "rejected"; code: "validation" | "version_conflict" | "identity_conflict"; message: string }>
  | StorageFault;
export type CommitResult = WriteResult | Readonly<{
  status: "already_committed"; commit_id: string; receipt: DurableReceipt;
}>;
export type FactIdentity = Static<typeof FactIdentitySchema>;
export type MemberEffect = Static<typeof MemberEffectSchema>;
export type SendIntentPayload = DeepReadonly<Static<typeof SendIntentPayloadSchema>>;
export type DeviceObservation =
  | Readonly<{ kind: "terminal"; result: NativeResult }>
  | Readonly<{ kind: "member"; member: MemberResult }>
  | Readonly<{ kind: "system_state"; state: SystemState }>
  | Readonly<{ kind: "resource_state"; resource: StateResource; state: ResourceState }>
  | Readonly<{ kind: "transport"; phase: "write_started" | "write_completed" | "write_fault"; code: string | null }>;
export type SavedDeviceFact = DeepReadonly<FactIdentity & { event_id: string; observation: DeviceObservation }>;
export type SavedDeviceObservationResult = Readonly<{ status: "saved"; fact: SavedDeviceFact; receipt: DurableReceipt }>
  | Exclude<WriteResult, { status: "durable" }>;
export type FactDraft =
  | Readonly<{ event_type: "send_intent"; correlation: Correlation; payload: SendIntentPayload }>
  | Readonly<{ event_type: "protocol_registered"; correlation: Correlation; payload: FactIdentity }>
  | Readonly<{ event_type: "device_observation"; correlation: Correlation; payload: FactIdentity & { observation: DeviceObservation } }>;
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
  | "simulation_initialized" | "task_accepted" | "task_control_committed" | "effect_committed"
  | "vision_context_committed" | "vision_conclusion_committed" | "budget_revision_committed"
  | "vision_project_committed" | "vision_result_committed" | "reconciliation_committed"
  | "recovery_committed";
export type BusinessCommitDraft<E extends { entity_kind: string; entity_id: string; version: number }, P extends JsonObject> = Readonly<{
  event_type: BusinessEventType; correlation: Correlation;
  commit_id: string; input_event_ids: readonly string[]; settlement_keys: readonly string[];
  changes: readonly EntityChange<E>[]; payload: P;
}>;
