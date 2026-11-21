import { Type } from "@sinclair/typebox";
import type { Static, TProperties, TUnion } from "@sinclair/typebox";
import { TitrationResidueDispositionSchema } from "./titration-residue.js";
import { ActionResultSchema } from "./action-decision.js";
import { TitrationProgressSchema } from "./action-progress.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";
import { EntityKind, PositiveInteger, Uuid, UnixMilliseconds } from "./common.js";
import type { DeepReadonly } from "./common.js";
import type { DurableReceipt } from "./journal.js";
import { CorrelationSchema, createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { TaskEntityChangeSchema } from "./task-commit.js";
import { TitrationSegmentRequestSchema } from "./titration-segment.js";
import { VisionBindingSchema } from "./vision-session.js";
import { VisionRunControlKind, VisionRunNoticeSchema } from "./vision-run-control.js";

export enum TitrationLifecycleOperation { Inspect = "inspect", PrepareIntake = "prepare_intake", PrepareTarget = "prepare_target", PrepareRefill = "prepare_refill", BeginFinalReview = "begin_final_review", ResolveFinalReview = "resolve_final_review", RecordVisionControl = "record_vision_control", CheckResidue = "check_residue", DisposeResidue = "dispose_residue", ContinuePostClean = "continue_post_clean", Complete = "complete", PauseUnknownDose = "pause_unknown_dose", PauseVisionWindow = "pause_vision_window" }
export enum FinalReviewOutcome { NeedsMore = "needs_more", Completed = "completed", Timeout = "final_review_timeout" }
const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const correlation = closed({ ...Type.Omit(CorrelationSchema, ["unit_id", "communication_generation", "pico_request_id", "member_index"]).properties,
  task_id: Uuid, action_id: Uuid, operation_id: Uuid });
const taskChange = closed({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger });
const payload = closed({ operation: Type.Literal(TitrationLifecycleOperation.Inspect), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, vision_session_id: Uuid, pause_id: Uuid,
  now_ms: UnixMilliseconds });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([]), settlement_keys: Type.Tuple([]), changes: Type.Tuple([taskChange]) };
export const TitrationInspectionDraftSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted), correlation, ...fields, payload });
const envelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...payload.properties, ...fields }));
export const TitrationInspectionRecordSchema = closed({ ...envelope.properties, correlation });
export type TitrationInspectionDraft = DeepReadonly<Static<typeof TitrationInspectionDraftSchema>>;
const intakePayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.PrepareIntake), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, inventory_id: Uuid, expected_inventory_version: PositiveInteger,
  parent_node_id: Uuid, transfer_node_id: Uuid, now_ms: UnixMilliseconds });
export const TitrationIntakeDraftSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted), correlation, ...fields, payload: intakePayload });
const intakeEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...intakePayload.properties, ...fields }));
export const TitrationIntakeRecordSchema = closed({ ...intakeEnvelope.properties, correlation });
export type TitrationIntakeDraft = DeepReadonly<Static<typeof TitrationIntakeDraftSchema>>;
const targetPayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.PrepareTarget), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, transfer_node_id: Uuid, now_ms: UnixMilliseconds });
export const TitrationTargetDraftSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted), correlation, ...fields, payload: targetPayload });
const targetEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...targetPayload.properties, ...fields }));
export const TitrationTargetRecordSchema = closed({ ...targetEnvelope.properties, correlation });
export type TitrationTargetDraft = DeepReadonly<Static<typeof TitrationTargetDraftSchema>>;
const refillCorrelation = closed({ task_id: Uuid, action_id: Uuid, vision_session_id: Uuid,
  request_id: Uuid, logical_operation_id: Uuid, operation_id: Uuid });
const refillPayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.PrepareRefill), action_result: Type.Null(),
  segment_accepted: Type.Literal(false), request: TitrationSegmentRequestSchema, binding: VisionBindingSchema, window_commit_id: Uuid,
  device_id: Uuid, expected_device_version: PositiveInteger, inventory_id: Uuid, expected_inventory_version: PositiveInteger,
  transfer_node_id: Uuid, now_ms: UnixMilliseconds });
const refillFields = { commit_id: Uuid, input_event_ids: Type.Tuple([Uuid]), settlement_keys: Type.Tuple([Type.String()]), changes: Type.Tuple([taskChange]) };
export const TitrationRefillDraftSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: refillCorrelation, ...refillFields, payload: refillPayload });
const refillEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...refillPayload.properties, ...refillFields }));
export const TitrationRefillRecordSchema = closed({ ...refillEnvelope.properties, correlation: refillCorrelation });
export type TitrationRefillDraft = DeepReadonly<Static<typeof TitrationRefillDraftSchema>>;
const reviewCorrelation = closed({ task_id: Uuid, action_id: Uuid, vision_session_id: Uuid, operation_id: Uuid });
const reviewPayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.BeginFinalReview), action_result: Type.Null(),
  binding: VisionBindingSchema, segment_request_id: Uuid, settlement_event_id: Uuid, final_review_id: Uuid, now_ms: UnixMilliseconds });
export const TitrationFinalReviewStartDraftSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: reviewCorrelation, ...refillFields, payload: reviewPayload });
const reviewEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...reviewPayload.properties, ...refillFields }));
export const TitrationFinalReviewStartRecordSchema = closed({ ...reviewEnvelope.properties, correlation: reviewCorrelation });
export type TitrationFinalReviewStartDraft = DeepReadonly<Static<typeof TitrationFinalReviewStartDraftSchema>>;
const resolvePayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.ResolveFinalReview), action_result: Type.Null(),
  binding: VisionBindingSchema, start_event_id: Uuid, final_review_id: Uuid, outcome: Type.Enum(FinalReviewOutcome),
  pause_id: Type.Union([Uuid, Type.Null()]), now_ms: UnixMilliseconds });
export const TitrationFinalReviewResolutionDraftSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: reviewCorrelation, ...refillFields, payload: resolvePayload });
const resolveEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...resolvePayload.properties, ...refillFields }));
export const TitrationFinalReviewResolutionRecordSchema = closed({ ...resolveEnvelope.properties, correlation: reviewCorrelation });
export type TitrationFinalReviewResolutionDraft = DeepReadonly<Static<typeof TitrationFinalReviewResolutionDraftSchema>>;
export type SavedFinalReviewStart = Readonly<{ commit: TitrationFinalReviewStartDraft; receipt: DurableReceipt }>;
export type SavedFinalReviewResolution = Readonly<{ commit: TitrationFinalReviewResolutionDraft; receipt: DurableReceipt }>;
const visionControlPayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.RecordVisionControl), action_result: Type.Null(),
  binding: VisionBindingSchema, control: VisionRunNoticeSchema, expected_device_version: PositiveInteger,
  pause_id: Type.Union([Uuid, Type.Null()]), now_ms: UnixMilliseconds });
export const TitrationVisionControlDraftSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: reviewCorrelation, ...refillFields, payload: visionControlPayload });
const visionControlEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...visionControlPayload.properties, ...refillFields }));
export const TitrationVisionControlRecordSchema = closed({ ...visionControlEnvelope.properties, correlation: reviewCorrelation });
export type TitrationVisionControlDraft = DeepReadonly<Static<typeof TitrationVisionControlDraftSchema>>;
export type SavedTitrationEndpoint = Readonly<{ commit: TitrationFinalReviewResolutionDraft | TitrationVisionControlDraft; receipt: DurableReceipt }>;
export function isConfirmedTitrationEndpoint(draft: TitrationFinalReviewResolutionDraft | TitrationVisionControlDraft): boolean {
  const { payload } = draft;
  return payload.operation === TitrationLifecycleOperation.RecordVisionControl
    ? payload.control.kind === VisionRunControlKind.Completed : payload.outcome === FinalReviewOutcome.Completed;
}
const residuePayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.CheckResidue), action_result: Type.Null(),
  endpoint_event_id: Uuid, device_id: Uuid, expected_device_version: PositiveInteger, pause_id: Uuid, now_ms: UnixMilliseconds });
export const TitrationResidueDraftSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: reviewCorrelation, ...refillFields, payload: residuePayload });
const residueEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...residuePayload.properties, ...refillFields }));
export const TitrationResidueRecordSchema = closed({ ...residueEnvelope.properties, correlation: reviewCorrelation });
export type TitrationResidueDraft = DeepReadonly<Static<typeof TitrationResidueDraftSchema>>;
const completePayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.Complete), endpoint_event_id: Uuid, lift_event_id: Uuid,
  device_id: Uuid, expected_device_version: PositiveInteger, now_ms: UnixMilliseconds,
  action_result: closed({ ...ActionResultSchema.properties, progress: TitrationProgressSchema.anyOf[1] }) });
const deviceChange = closed({ entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid, expected_version: PositiveInteger, replacement: SimulationDeviceEntitySchema });
const dispositionPayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.DisposeResidue), action_result: Type.Null(),
  disposition: TitrationResidueDispositionSchema, verified_device_state_version: PositiveInteger, expected_task_version: PositiveInteger, expected_plan_revision: PositiveInteger,
  pause_id: Uuid, device_id: Uuid, now_ms: UnixMilliseconds });
const dispositionFields = { ...fields, input_event_ids: Type.Union([Type.Tuple([Uuid]), Type.Tuple([Uuid, Uuid])]), settlement_keys: Type.Tuple([Type.String()]), changes: Type.Tuple([taskChange, deviceChange]) };
export const TitrationDispositionDraftSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation, ...dispositionFields, payload: dispositionPayload });
const dispositionEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...dispositionPayload.properties, ...dispositionFields }));
export const TitrationDispositionRecordSchema = closed({ ...dispositionEnvelope.properties, correlation });
export type TitrationDispositionDraft = DeepReadonly<Static<typeof TitrationDispositionDraftSchema>>;
const cyclePayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.ContinuePostClean), action_result: Type.Null(), device_id: Uuid,
  expected_device_version: PositiveInteger, inventory_id: Uuid, expected_inventory_version: PositiveInteger, parent_node_id: Uuid, clean_node_id: Uuid, now_ms: UnixMilliseconds });
export const TitrationCleanCycleDraftSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted), correlation, ...fields, payload: cyclePayload });
const cycleEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...cyclePayload.properties, ...fields }));
export const TitrationCleanCycleRecordSchema = closed({ ...cycleEnvelope.properties, correlation });
export type TitrationCleanCycleDraft = DeepReadonly<Static<typeof TitrationCleanCycleDraftSchema>>;
const completeFields = { ...fields, input_event_ids: Type.Tuple([Uuid, Uuid]), changes: Type.Tuple([taskChange, deviceChange]) };
export const TitrationCompletionDraftSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: reviewCorrelation, ...completeFields, payload: completePayload });
const completeEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...completePayload.properties, ...completeFields }));
export const TitrationCompletionRecordSchema = closed({ ...completeEnvelope.properties, correlation: reviewCorrelation });
export type TitrationCompletionDraft = DeepReadonly<Static<typeof TitrationCompletionDraftSchema>>;
const unknownDosePayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.PauseUnknownDose), action_result: Type.Null(),
  segment_request_id: Uuid, pause_id: Uuid, now_ms: UnixMilliseconds });
export const TitrationUnknownDoseDraftSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: reviewCorrelation, ...refillFields, payload: unknownDosePayload });
const unknownDoseEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...unknownDosePayload.properties, ...refillFields }));
export const TitrationUnknownDoseRecordSchema = closed({ ...unknownDoseEnvelope.properties, correlation: reviewCorrelation });
export type TitrationUnknownDoseDraft = DeepReadonly<Static<typeof TitrationUnknownDoseDraftSchema>>;
const closedWindowPayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.PauseVisionWindow), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, pause_id: Uuid, now_ms: UnixMilliseconds });
export const TitrationVisionWindowPauseDraftSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted),
  correlation: reviewCorrelation, ...refillFields, payload: closedWindowPayload });
const closedWindowEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...closedWindowPayload.properties, ...refillFields }));
export const TitrationVisionWindowPauseRecordSchema = closed({ ...closedWindowEnvelope.properties, correlation: reviewCorrelation });
export type TitrationVisionWindowPauseDraft = DeepReadonly<Static<typeof TitrationVisionWindowPauseDraftSchema>>;
export const TitrationLifecycleDraftSchema: TUnion<[typeof TitrationInspectionDraftSchema, typeof TitrationIntakeDraftSchema, typeof TitrationTargetDraftSchema, typeof TitrationRefillDraftSchema, typeof TitrationFinalReviewStartDraftSchema, typeof TitrationFinalReviewResolutionDraftSchema, typeof TitrationResidueDraftSchema, typeof TitrationCompletionDraftSchema, typeof TitrationUnknownDoseDraftSchema, typeof TitrationVisionWindowPauseDraftSchema, typeof TitrationDispositionDraftSchema, typeof TitrationCleanCycleDraftSchema, typeof TitrationVisionControlDraftSchema]>
  = Type.Union([TitrationInspectionDraftSchema, TitrationIntakeDraftSchema, TitrationTargetDraftSchema, TitrationRefillDraftSchema, TitrationFinalReviewStartDraftSchema, TitrationFinalReviewResolutionDraftSchema, TitrationResidueDraftSchema, TitrationCompletionDraftSchema, TitrationUnknownDoseDraftSchema, TitrationVisionWindowPauseDraftSchema, TitrationDispositionDraftSchema, TitrationCleanCycleDraftSchema, TitrationVisionControlDraftSchema]);
export const TitrationLifecycleRecordSchema: TUnion<[typeof TitrationInspectionRecordSchema, typeof TitrationIntakeRecordSchema, typeof TitrationTargetRecordSchema, typeof TitrationRefillRecordSchema, typeof TitrationFinalReviewStartRecordSchema, typeof TitrationFinalReviewResolutionRecordSchema, typeof TitrationResidueRecordSchema, typeof TitrationCompletionRecordSchema, typeof TitrationUnknownDoseRecordSchema, typeof TitrationVisionWindowPauseRecordSchema, typeof TitrationDispositionRecordSchema, typeof TitrationCleanCycleRecordSchema, typeof TitrationVisionControlRecordSchema]>
  = Type.Union([TitrationInspectionRecordSchema, TitrationIntakeRecordSchema, TitrationTargetRecordSchema, TitrationRefillRecordSchema, TitrationFinalReviewStartRecordSchema, TitrationFinalReviewResolutionRecordSchema, TitrationResidueRecordSchema, TitrationCompletionRecordSchema, TitrationUnknownDoseRecordSchema, TitrationVisionWindowPauseRecordSchema, TitrationDispositionRecordSchema, TitrationCleanCycleRecordSchema, TitrationVisionControlRecordSchema]);
export type TitrationLifecycleDraft = TitrationInspectionDraft | TitrationIntakeDraft | TitrationTargetDraft | TitrationRefillDraft | TitrationFinalReviewStartDraft | TitrationFinalReviewResolutionDraft | TitrationResidueDraft | TitrationCompletionDraft | TitrationUnknownDoseDraft | TitrationVisionWindowPauseDraft | TitrationDispositionDraft | TitrationCleanCycleDraft | TitrationVisionControlDraft;
