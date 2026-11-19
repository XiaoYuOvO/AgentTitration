import { Type } from "@sinclair/typebox";
import type { Static, TProperties, TUnion } from "@sinclair/typebox";
import { ActionResultSchema } from "./action-decision.js";
import { TitrationProgressSchema } from "./action-progress.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";
import { EntityKind, PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import type { DurableReceipt } from "./journal.js";
import { CorrelationSchema, createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { RecoveryInputSchema } from "./recovery-input.js";
import { TaskEntityChangeSchema } from "./task-commit.js";
import { TitrationSegmentRequestSchema } from "./titration-segment.js";
import { VisionBindingSchema } from "./vision-session.js";

export enum TitrationLifecycleOperation { Inspect = "inspect", PrepareIntake = "prepare_intake", PrepareTarget = "prepare_target", PrepareRefill = "prepare_refill", BeginFinalReview = "begin_final_review", ResolveFinalReview = "resolve_final_review", CheckResidue = "check_residue", Complete = "complete", PauseUnknownDose = "pause_unknown_dose", PauseVisionWindow = "pause_vision_window" }
export enum FinalReviewOutcome { NeedsMore = "needs_more", Completed = "completed", Timeout = "final_review_timeout" }
const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const correlation = closed({ ...Type.Omit(CorrelationSchema, ["unit_id", "communication_generation", "pico_request_id", "member_index"]).properties,
  task_id: Uuid, action_id: Uuid, operation_id: Uuid });
const taskChange = closed({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger });
const payload = closed({ operation: Type.Literal(TitrationLifecycleOperation.Inspect), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, vision_session_id: Uuid, pause_id: Uuid,
  now_ms: RecoveryInputSchema.properties.now_ms });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([]), settlement_keys: Type.Tuple([]), changes: Type.Tuple([taskChange]) };
export const TitrationInspectionCommitSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted), correlation, ...fields, payload });
const envelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...payload.properties, ...fields }));
export const TitrationInspectionRecordSchema = closed({ ...envelope.properties, correlation });
export type TitrationInspectionCommit = DeepReadonly<Static<typeof TitrationInspectionCommitSchema>>;
const intakePayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.PrepareIntake), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, inventory_id: Uuid, expected_inventory_version: PositiveInteger,
  parent_node_id: Uuid, transfer_node_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
export const TitrationIntakeCommitSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted), correlation, ...fields, payload: intakePayload });
const intakeEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...intakePayload.properties, ...fields }));
export const TitrationIntakeRecordSchema = closed({ ...intakeEnvelope.properties, correlation });
export type TitrationIntakeCommit = DeepReadonly<Static<typeof TitrationIntakeCommitSchema>>;
const targetPayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.PrepareTarget), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, transfer_node_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
export const TitrationTargetCommitSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted), correlation, ...fields, payload: targetPayload });
const targetEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...targetPayload.properties, ...fields }));
export const TitrationTargetRecordSchema = closed({ ...targetEnvelope.properties, correlation });
export type TitrationTargetCommit = DeepReadonly<Static<typeof TitrationTargetCommitSchema>>;
const refillCorrelation = closed({ task_id: Uuid, action_id: Uuid, vision_session_id: Uuid,
  request_id: Uuid, logical_operation_id: Uuid, operation_id: Uuid });
const refillPayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.PrepareRefill), action_result: Type.Null(),
  segment_accepted: Type.Literal(false), request: TitrationSegmentRequestSchema, binding: VisionBindingSchema, window_commit_id: Uuid,
  device_id: Uuid, expected_device_version: PositiveInteger, inventory_id: Uuid, expected_inventory_version: PositiveInteger,
  transfer_node_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
const refillFields = { commit_id: Uuid, input_event_ids: Type.Tuple([Uuid]), settlement_keys: Type.Tuple([Type.String()]), changes: Type.Tuple([taskChange]) };
export const TitrationRefillCommitSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: refillCorrelation, ...refillFields, payload: refillPayload });
const refillEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...refillPayload.properties, ...refillFields }));
export const TitrationRefillRecordSchema = closed({ ...refillEnvelope.properties, correlation: refillCorrelation });
export type TitrationRefillCommit = DeepReadonly<Static<typeof TitrationRefillCommitSchema>>;
const reviewCorrelation = closed({ task_id: Uuid, action_id: Uuid, vision_session_id: Uuid, operation_id: Uuid });
const reviewPayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.BeginFinalReview), action_result: Type.Null(),
  binding: VisionBindingSchema, segment_request_id: Uuid, settlement_event_id: Uuid, final_review_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
export const TitrationFinalReviewStartCommitSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: reviewCorrelation, ...refillFields, payload: reviewPayload });
const reviewEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...reviewPayload.properties, ...refillFields }));
export const TitrationFinalReviewStartRecordSchema = closed({ ...reviewEnvelope.properties, correlation: reviewCorrelation });
export type TitrationFinalReviewStartCommit = DeepReadonly<Static<typeof TitrationFinalReviewStartCommitSchema>>;
const resolvePayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.ResolveFinalReview), action_result: Type.Null(),
  binding: VisionBindingSchema, start_event_id: Uuid, final_review_id: Uuid, outcome: Type.Enum(FinalReviewOutcome),
  pause_id: Type.Union([Uuid, Type.Null()]), now_ms: RecoveryInputSchema.properties.now_ms });
export const TitrationFinalReviewResolutionCommitSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: reviewCorrelation, ...refillFields, payload: resolvePayload });
const resolveEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...resolvePayload.properties, ...refillFields }));
export const TitrationFinalReviewResolutionRecordSchema = closed({ ...resolveEnvelope.properties, correlation: reviewCorrelation });
export type TitrationFinalReviewResolutionCommit = DeepReadonly<Static<typeof TitrationFinalReviewResolutionCommitSchema>>;
export type SavedFinalReviewStart = Readonly<{ draft: TitrationFinalReviewStartCommit; receipt: DurableReceipt }>;
export type SavedFinalReviewResolution = Readonly<{ draft: TitrationFinalReviewResolutionCommit; receipt: DurableReceipt }>;
const residuePayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.CheckResidue), action_result: Type.Null(),
  endpoint_event_id: Uuid, device_id: Uuid, expected_device_version: PositiveInteger, pause_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
export const TitrationResidueCommitSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: reviewCorrelation, ...refillFields, payload: residuePayload });
const residueEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...residuePayload.properties, ...refillFields }));
export const TitrationResidueRecordSchema = closed({ ...residueEnvelope.properties, correlation: reviewCorrelation });
export type TitrationResidueCommit = DeepReadonly<Static<typeof TitrationResidueCommitSchema>>;
const completePayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.Complete), endpoint_event_id: Uuid, lift_event_id: Uuid,
  device_id: Uuid, expected_device_version: PositiveInteger, now_ms: RecoveryInputSchema.properties.now_ms,
  action_result: closed({ ...ActionResultSchema.properties, progress: TitrationProgressSchema.anyOf[1] }) });
const deviceChange = closed({ entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid, expected_version: PositiveInteger, replacement: SimulationDeviceEntitySchema });
const completeFields = { ...fields, input_event_ids: Type.Tuple([Uuid, Uuid]), changes: Type.Tuple([taskChange, deviceChange]) };
export const TitrationCompletionCommitSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: reviewCorrelation, ...completeFields, payload: completePayload });
const completeEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...completePayload.properties, ...completeFields }));
export const TitrationCompletionRecordSchema = closed({ ...completeEnvelope.properties, correlation: reviewCorrelation });
export type TitrationCompletionCommit = DeepReadonly<Static<typeof TitrationCompletionCommitSchema>>;
const unknownDosePayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.PauseUnknownDose), action_result: Type.Null(),
  segment_request_id: Uuid, pause_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
export const TitrationUnknownDoseCommitSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: reviewCorrelation, ...refillFields, payload: unknownDosePayload });
const unknownDoseEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...unknownDosePayload.properties, ...refillFields }));
export const TitrationUnknownDoseRecordSchema = closed({ ...unknownDoseEnvelope.properties, correlation: reviewCorrelation });
export type TitrationUnknownDoseCommit = DeepReadonly<Static<typeof TitrationUnknownDoseCommitSchema>>;
const closedWindowPayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.PauseVisionWindow), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, pause_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
export const TitrationVisionWindowPauseCommitSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: reviewCorrelation, ...refillFields, payload: closedWindowPayload });
const closedWindowEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...closedWindowPayload.properties, ...refillFields }));
export const TitrationVisionWindowPauseRecordSchema = closed({ ...closedWindowEnvelope.properties, correlation: reviewCorrelation });
export type TitrationVisionWindowPauseCommit = DeepReadonly<Static<typeof TitrationVisionWindowPauseCommitSchema>>;
export const TitrationLifecycleCommitSchema: TUnion<[typeof TitrationInspectionCommitSchema, typeof TitrationIntakeCommitSchema, typeof TitrationTargetCommitSchema, typeof TitrationRefillCommitSchema, typeof TitrationFinalReviewStartCommitSchema, typeof TitrationFinalReviewResolutionCommitSchema, typeof TitrationResidueCommitSchema, typeof TitrationCompletionCommitSchema, typeof TitrationUnknownDoseCommitSchema, typeof TitrationVisionWindowPauseCommitSchema]>
  = Type.Union([TitrationInspectionCommitSchema, TitrationIntakeCommitSchema, TitrationTargetCommitSchema, TitrationRefillCommitSchema, TitrationFinalReviewStartCommitSchema, TitrationFinalReviewResolutionCommitSchema, TitrationResidueCommitSchema, TitrationCompletionCommitSchema, TitrationUnknownDoseCommitSchema, TitrationVisionWindowPauseCommitSchema]);
export const TitrationLifecycleRecordSchema: TUnion<[typeof TitrationInspectionRecordSchema, typeof TitrationIntakeRecordSchema, typeof TitrationTargetRecordSchema, typeof TitrationRefillRecordSchema, typeof TitrationFinalReviewStartRecordSchema, typeof TitrationFinalReviewResolutionRecordSchema, typeof TitrationResidueRecordSchema, typeof TitrationCompletionRecordSchema, typeof TitrationUnknownDoseRecordSchema, typeof TitrationVisionWindowPauseRecordSchema]>
  = Type.Union([TitrationInspectionRecordSchema, TitrationIntakeRecordSchema, TitrationTargetRecordSchema, TitrationRefillRecordSchema, TitrationFinalReviewStartRecordSchema, TitrationFinalReviewResolutionRecordSchema, TitrationResidueRecordSchema, TitrationCompletionRecordSchema, TitrationUnknownDoseRecordSchema, TitrationVisionWindowPauseRecordSchema]);
export type TitrationLifecycleCommit = TitrationInspectionCommit | TitrationIntakeCommit | TitrationTargetCommit | TitrationRefillCommit | TitrationFinalReviewStartCommit | TitrationFinalReviewResolutionCommit | TitrationResidueCommit | TitrationCompletionCommit | TitrationUnknownDoseCommit | TitrationVisionWindowPauseCommit;
