import { Type } from "@sinclair/typebox";
import type { Static, TUnion } from "@sinclair/typebox";
import { ClientPurpose, PositiveInteger, Uuid, UnixMilliseconds } from "./common.js";
import type { DeepReadonly } from "./common.js";
import type { DurableReceipt } from "./journal.js";
import { createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { TaskEntityChangeSchema } from "./task-commit.js";
import { VisionBindingSchema } from "./vision-session.js";

export enum VisionContextOperation { OpenWindow = "open_window", NextWindow = "next_window", RefillWindow = "refill_window", ResumeWindow = "resume_window" }
const correlation = Type.Object({ task_id: Uuid, action_id: Uuid, vision_session_id: Uuid, operation_id: Uuid }, { additionalProperties: false });
const payload = Type.Object({ operation: Type.Literal(VisionContextOperation.OpenWindow), action_result: Type.Null(), binding: VisionBindingSchema,
  ready_event_id: Uuid, dose_epoch: Uuid, now_ms: UnixMilliseconds }, { additionalProperties: false });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([Uuid]), settlement_keys: Type.Tuple([Type.String()]),
  changes: Type.Tuple([Type.Object({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger }, { additionalProperties: false })]) };
export const InitialVisionWindowDraftSchema = Type.Object({ event_type: Type.Literal(JournalEventType.VisionContextCommitted), correlation, ...fields, payload }, { additionalProperties: false });
const envelope = createJournalRecordSchema(JournalEventType.VisionContextCommitted, Type.Object({ ...payload.properties, ...fields }, { additionalProperties: false }));
export const InitialVisionWindowRecordSchema = Type.Object({ ...envelope.properties, correlation }, { additionalProperties: false });
export type InitialVisionWindowDraft = DeepReadonly<Static<typeof InitialVisionWindowDraftSchema>>;
const nextPayload = Type.Object({ operation: Type.Literal(VisionContextOperation.NextWindow), action_result: Type.Null(), binding: VisionBindingSchema,
  segment_request_id: Uuid, settlement_event_id: Uuid, dose_epoch: Uuid, now_ms: UnixMilliseconds }, { additionalProperties: false });
export const NextVisionWindowDraftSchema = Type.Object({ event_type: Type.Literal(JournalEventType.VisionContextCommitted), correlation, ...fields, payload: nextPayload }, { additionalProperties: false });
const nextEnvelope = createJournalRecordSchema(JournalEventType.VisionContextCommitted, Type.Object({ ...nextPayload.properties, ...fields }, { additionalProperties: false }));
export const NextVisionWindowRecordSchema = Type.Object({ ...nextEnvelope.properties, correlation }, { additionalProperties: false });
export type NextVisionWindowDraft = DeepReadonly<Static<typeof NextVisionWindowDraftSchema>>;
const refillPayload = Type.Object({ operation: Type.Literal(VisionContextOperation.RefillWindow), action_result: Type.Null(), binding: VisionBindingSchema,
  refill_request_id: Uuid, refill_event_id: Uuid, valve_operation_id: Uuid, settlement_event_id: Uuid,
  dose_epoch: Uuid, now_ms: UnixMilliseconds }, { additionalProperties: false });
const refillFields = { ...fields, input_event_ids: Type.Tuple([Uuid, Uuid]) };
export const RefillVisionWindowDraftSchema = Type.Object({ event_type: Type.Literal(JournalEventType.VisionContextCommitted), correlation,
  ...refillFields, payload: refillPayload }, { additionalProperties: false });
const refillEnvelope = createJournalRecordSchema(JournalEventType.VisionContextCommitted, Type.Object({ ...refillPayload.properties, ...refillFields }, { additionalProperties: false }));
export const RefillVisionWindowRecordSchema = Type.Object({ ...refillEnvelope.properties, correlation }, { additionalProperties: false });
export type RefillVisionWindowDraft = DeepReadonly<Static<typeof RefillVisionWindowDraftSchema>>;
export const TitrationResumeInputSchema = Type.Object({ task_id: Uuid, expected_task_version: PositiveInteger,
  expected_plan_revision: PositiveInteger, pause_id: Uuid }, { additionalProperties: false });
const resumeAuthority = { purpose: Type.Union([Type.Literal(ClientPurpose.Mcp), Type.Literal(ClientPurpose.Management)]), session_id: Uuid, request_id: Uuid };
const resumeCorrelation = Type.Object({ ...correlation.properties, ...resumeAuthority }, { additionalProperties: false });
const resumePayload = Type.Object({ ...payload.properties, operation: Type.Literal(VisionContextOperation.ResumeWindow),
  input: TitrationResumeInputSchema }, { additionalProperties: false });
export const ResumeVisionWindowDraftSchema = Type.Object({ event_type: Type.Literal(JournalEventType.VisionContextCommitted),
  correlation: resumeCorrelation, ...fields, payload: resumePayload }, { additionalProperties: false });
const resumeEnvelope = createJournalRecordSchema(JournalEventType.VisionContextCommitted, Type.Object({ ...resumePayload.properties, ...fields }, { additionalProperties: false }));
export const ResumeVisionWindowRecordSchema = Type.Object({ ...resumeEnvelope.properties, correlation: resumeCorrelation }, { additionalProperties: false });
export type ResumeVisionWindowDraft = DeepReadonly<Static<typeof ResumeVisionWindowDraftSchema>>;
export type ResumeVisionWindowIdentity = VisionWindowIdentity & Readonly<{
  purpose: ClientPurpose.Mcp | ClientPurpose.Management; session_id: string; request_id: string;
  input: DeepReadonly<Static<typeof TitrationResumeInputSchema>>;
}>;
export const VisionWindowDraftSchema: TUnion<[typeof InitialVisionWindowDraftSchema, typeof NextVisionWindowDraftSchema, typeof RefillVisionWindowDraftSchema, typeof ResumeVisionWindowDraftSchema]>
  = Type.Union([InitialVisionWindowDraftSchema, NextVisionWindowDraftSchema, RefillVisionWindowDraftSchema, ResumeVisionWindowDraftSchema]);
export const VisionWindowRecordSchema: TUnion<[typeof InitialVisionWindowRecordSchema, typeof NextVisionWindowRecordSchema, typeof RefillVisionWindowRecordSchema, typeof ResumeVisionWindowRecordSchema]>
  = Type.Union([InitialVisionWindowRecordSchema, NextVisionWindowRecordSchema, RefillVisionWindowRecordSchema, ResumeVisionWindowRecordSchema]);
export type VisionWindowIdentity = Readonly<{ commit_id: string; operation_id: string; dose_epoch: string; now_ms: number }>;
export type VisionWindowDraft = InitialVisionWindowDraft | NextVisionWindowDraft | RefillVisionWindowDraft | ResumeVisionWindowDraft;
export type SavedVisionWindow = Readonly<{ commit: VisionWindowDraft; receipt: DurableReceipt }>;
export function visionWindowSettlementKey(binding_id: string): string { return `vision/${binding_id}/open_window`; }
export function nextVisionWindowSettlementKey(event_id: string): string { return `vision/settlement/${event_id}/open_window`; }
export function refillVisionWindowSettlementKey(event_id: string): string { return `vision/refill/${event_id}/open_window`; }
