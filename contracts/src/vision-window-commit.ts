import { Type } from "@sinclair/typebox";
import type { Static, TUnion } from "@sinclair/typebox";
import { PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import type { DurableReceipt } from "./journal.js";
import { createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { RecoveryInputSchema } from "./recovery-input.js";
import { TaskEntityChangeSchema } from "./task-commit.js";
import { VisionBindingSchema } from "./vision-session.js";

export enum VisionContextOperation { OpenWindow = "open_window", NextWindow = "next_window", RefillWindow = "refill_window" }
export const VisionWindowIdentitySchema = Type.Object({ commit_id: Uuid, operation_id: Uuid, dose_epoch: Uuid,
  now_ms: RecoveryInputSchema.properties.now_ms }, { additionalProperties: false });
const correlation = Type.Object({ task_id: Uuid, action_id: Uuid, vision_session_id: Uuid, operation_id: Uuid }, { additionalProperties: false });
const payload = Type.Object({ operation: Type.Literal(VisionContextOperation.OpenWindow), action_result: Type.Null(), binding: VisionBindingSchema,
  ready_event_id: Uuid, dose_epoch: Uuid, now_ms: RecoveryInputSchema.properties.now_ms }, { additionalProperties: false });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([Uuid]), settlement_keys: Type.Tuple([Type.String()]),
  changes: Type.Tuple([Type.Object({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger }, { additionalProperties: false })]) };
export const InitialVisionWindowCommitSchema = Type.Object({ event_type: Type.Literal(JournalEventType.VisionContextCommitted), correlation, ...fields, payload }, { additionalProperties: false });
const envelope = createJournalRecordSchema(JournalEventType.VisionContextCommitted, Type.Object({ ...payload.properties, ...fields }, { additionalProperties: false }));
export const InitialVisionWindowRecordSchema = Type.Object({ ...envelope.properties, correlation }, { additionalProperties: false });
export type InitialVisionWindowCommit = DeepReadonly<Static<typeof InitialVisionWindowCommitSchema>>;
const nextPayload = Type.Object({ operation: Type.Literal(VisionContextOperation.NextWindow), action_result: Type.Null(), binding: VisionBindingSchema,
  segment_request_id: Uuid, settlement_event_id: Uuid, dose_epoch: Uuid, now_ms: RecoveryInputSchema.properties.now_ms }, { additionalProperties: false });
export const NextVisionWindowCommitSchema = Type.Object({ event_type: Type.Literal(JournalEventType.VisionContextCommitted), correlation, ...fields, payload: nextPayload }, { additionalProperties: false });
const nextEnvelope = createJournalRecordSchema(JournalEventType.VisionContextCommitted, Type.Object({ ...nextPayload.properties, ...fields }, { additionalProperties: false }));
export const NextVisionWindowRecordSchema = Type.Object({ ...nextEnvelope.properties, correlation }, { additionalProperties: false });
export type NextVisionWindowCommit = DeepReadonly<Static<typeof NextVisionWindowCommitSchema>>;
const refillPayload = Type.Object({ operation: Type.Literal(VisionContextOperation.RefillWindow), action_result: Type.Null(), binding: VisionBindingSchema,
  refill_request_id: Uuid, refill_event_id: Uuid, valve_operation_id: Uuid, settlement_event_id: Uuid,
  dose_epoch: Uuid, now_ms: RecoveryInputSchema.properties.now_ms }, { additionalProperties: false });
const refillFields = { ...fields, input_event_ids: Type.Tuple([Uuid, Uuid]) };
export const RefillVisionWindowCommitSchema = Type.Object({ event_type: Type.Literal(JournalEventType.VisionContextCommitted), correlation,
  ...refillFields, payload: refillPayload }, { additionalProperties: false });
const refillEnvelope = createJournalRecordSchema(JournalEventType.VisionContextCommitted, Type.Object({ ...refillPayload.properties, ...refillFields }, { additionalProperties: false }));
export const RefillVisionWindowRecordSchema = Type.Object({ ...refillEnvelope.properties, correlation }, { additionalProperties: false });
export type RefillVisionWindowCommit = DeepReadonly<Static<typeof RefillVisionWindowCommitSchema>>;
export const VisionWindowCommitSchema: TUnion<[typeof InitialVisionWindowCommitSchema, typeof NextVisionWindowCommitSchema, typeof RefillVisionWindowCommitSchema]>
  = Type.Union([InitialVisionWindowCommitSchema, NextVisionWindowCommitSchema, RefillVisionWindowCommitSchema]);
export const VisionWindowRecordSchema: TUnion<[typeof InitialVisionWindowRecordSchema, typeof NextVisionWindowRecordSchema, typeof RefillVisionWindowRecordSchema]>
  = Type.Union([InitialVisionWindowRecordSchema, NextVisionWindowRecordSchema, RefillVisionWindowRecordSchema]);
export type VisionWindowIdentity = DeepReadonly<Static<typeof VisionWindowIdentitySchema>>;
export type VisionWindowCommit = InitialVisionWindowCommit | NextVisionWindowCommit | RefillVisionWindowCommit;
export type SavedVisionWindow = Readonly<{ draft: VisionWindowCommit; receipt: DurableReceipt }>;
export function visionWindowSettlementKey(binding_id: string): string { return `vision/${binding_id}/open_window`; }
export function nextVisionWindowSettlementKey(event_id: string): string { return `vision/settlement/${event_id}/open_window`; }
export function refillVisionWindowSettlementKey(event_id: string): string { return `vision/refill/${event_id}/open_window`; }
