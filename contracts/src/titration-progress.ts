export enum TitrationConclusion {
  NeedsMore = "needs_more",
  Completed = "completed",
}
export enum ActiveSegmentPhase {
  Reserved = "reserved",
  Inflight = "inflight",
  Stopping = "stopping",
  Settled = "settled",
  Unresolved = "unresolved",
}
export enum RefillRequestPhase {
  Refilling = "refilling",
  Ready = "ready",
  Cancelled = "cancelled",
}
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeDecimalInteger, NonNegativeInteger, PositiveInteger, Timestamp, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { CleanProgressSchema, TransferProgressSchema } from "./action-subprogress.js";

const conclusion = Type.Union([Type.Literal(TitrationConclusion.NeedsMore), Type.Literal(TitrationConclusion.Completed)]);
export const ActiveSegmentSchema = Type.Object({
  request_id: Uuid, logical_operation_id: Uuid, operation_id: Uuid, unit_id: Uuid,
  dose_epoch: Uuid, reserved_steps: NonNegativeDecimalInteger,
  phase: Type.Union(([ActiveSegmentPhase.Reserved, ActiveSegmentPhase.Inflight, ActiveSegmentPhase.Stopping, ActiveSegmentPhase.Settled, ActiveSegmentPhase.Unresolved] as const).map((phase) => Type.Literal(phase))),
}, { additionalProperties: false });
export const RefillRequestSchema = Type.Object({
  request_id: Uuid, logical_operation_id: Uuid, dose_epoch: Uuid,
  phase: Type.Union([Type.Literal(RefillRequestPhase.Refilling), Type.Literal(RefillRequestPhase.Ready), Type.Literal(RefillRequestPhase.Cancelled)]),
}, { additionalProperties: false });
export const FinalReviewSchema = Type.Object({
  final_review_id: Uuid, progress_seq: NonNegativeInteger, deadline_at: Timestamp,
  conclusion: Type.Union([conclusion, Type.Null()]),
}, { additionalProperties: false });
export const TitrationEndpointSchema = Type.Object({
  conclusion, event_id: Uuid, vision_session_id: Uuid, plan_revision: PositiveInteger, binding_id: Uuid,
}, { additionalProperties: false });
export enum RefillStage {
  Inspect = "inspect",
  Lift = "lift",
  Source = "source",
  LowerSource = "lower_source",
  IntakeValve = "intake_valve",
  Aspirate = "aspirate",
  LiftAfter = "lift_after",
  Target = "target",
  LowerTarget = "lower_target",
  DispenseValve = "dispense_valve",
  Done = "done",
}
export const RefillStageSchema = Type.Enum(RefillStage);
export const TitrationStateSchema = Type.Object({
  vision_session_id: Uuid, dose_epoch: Type.Union([Uuid, Type.Null()]), plan_revision: PositiveInteger,
  budget_nl: NonNegativeDecimalInteger, used_steps: NonNegativeDecimalInteger, reserved_steps: NonNegativeDecimalInteger,
  active_segment: Type.Union([ActiveSegmentSchema, Type.Null()]),
  refill_request: Type.Union([RefillRequestSchema, Type.Null()]),
  final_review: Type.Union([FinalReviewSchema, Type.Null()]),
  endpoint: Type.Union([TitrationEndpointSchema, Type.Null()]),
  refill_stage: Type.Union([RefillStageSchema, Type.Null()]),
  clean_progress: Type.Union([CleanProgressSchema, Type.Null()]),
  transfer_progress: Type.Union([TransferProgressSchema, Type.Null()]),
}, { additionalProperties: false });
export type ActiveSegment = DeepReadonly<Static<typeof ActiveSegmentSchema>>;
export type RefillRequest = DeepReadonly<Static<typeof RefillRequestSchema>>;
export type FinalReview = DeepReadonly<Static<typeof FinalReviewSchema>>;
export type TitrationEndpoint = DeepReadonly<Static<typeof TitrationEndpointSchema>>;
export type TitrationState = DeepReadonly<Static<typeof TitrationStateSchema>>;
