import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeDecimalInteger, NonNegativeInteger, PositiveInteger, Timestamp, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { CleanProgressSchema, TransferProgressSchema } from "./action-subprogress.js";

const conclusion = Type.Union([Type.Literal("needs_more"), Type.Literal("completed")]);
export const ActiveSegmentSchema = Type.Object({
  request_id: Uuid, logical_operation_id: Uuid, operation_id: Uuid, unit_id: Uuid,
  dose_epoch: Uuid, reserved_steps: NonNegativeDecimalInteger,
  phase: Type.Union((["reserved", "inflight", "stopping", "settled", "unresolved"] as const).map((phase) => Type.Literal(phase))),
}, { additionalProperties: false });
export const RefillRequestSchema = Type.Object({
  request_id: Uuid, logical_operation_id: Uuid, dose_epoch: Uuid,
  phase: Type.Union([Type.Literal("refilling"), Type.Literal("ready"), Type.Literal("cancelled")]),
}, { additionalProperties: false });
export const FinalReviewSchema = Type.Object({
  final_review_id: Uuid, progress_seq: NonNegativeInteger, deadline_at: Timestamp,
  conclusion: Type.Union([conclusion, Type.Null()]),
}, { additionalProperties: false });
export const EndpointSchema = Type.Object({
  conclusion, event_id: Uuid, vision_session_id: Uuid, plan_revision: PositiveInteger, binding_id: Uuid,
}, { additionalProperties: false });
export const RefillStageSchema = Type.Union(([
  "inspect", "lift", "source", "lower_source", "intake_valve", "aspirate", "lift_after",
  "target", "lower_target", "dispense_valve", "done",
] as const).map((stage) => Type.Literal(stage)));
export const TitrationStateSchema = Type.Object({
  vision_session_id: Uuid, dose_epoch: Type.Union([Uuid, Type.Null()]), plan_revision: PositiveInteger,
  budget_nl: NonNegativeDecimalInteger, used_steps: NonNegativeDecimalInteger, reserved_steps: NonNegativeDecimalInteger,
  active_segment: Type.Union([ActiveSegmentSchema, Type.Null()]),
  refill_request: Type.Union([RefillRequestSchema, Type.Null()]),
  final_review: Type.Union([FinalReviewSchema, Type.Null()]),
  endpoint: Type.Union([EndpointSchema, Type.Null()]),
  refill_stage: Type.Union([RefillStageSchema, Type.Null()]),
  clean_progress: Type.Union([CleanProgressSchema, Type.Null()]),
  transfer_progress: Type.Union([TransferProgressSchema, Type.Null()]),
}, { additionalProperties: false });
export type ActiveSegment = DeepReadonly<Static<typeof ActiveSegmentSchema>>;
export type RefillRequest = DeepReadonly<Static<typeof RefillRequestSchema>>;
export type FinalReview = DeepReadonly<Static<typeof FinalReviewSchema>>;
export type Endpoint = DeepReadonly<Static<typeof EndpointSchema>>;
export type TitrationState = DeepReadonly<Static<typeof TitrationStateSchema>>;
