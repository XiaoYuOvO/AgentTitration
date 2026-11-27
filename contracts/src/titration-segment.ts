import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import type { DurableReceipt } from "./journal.js";
import type { SimulationTitrationSegmentReserveDraft, SimulationTitrationSegmentSettleDraft } from "./simulation-commit.js";

export const TitrationSegmentRequestSchema = Type.Object({ service_instance_id: Uuid, request_id: Uuid, task_id: Uuid,
  action_id: Uuid, vision_session_id: Uuid, plan_revision: PositiveInteger, dose_epoch: Uuid, logical_operation_id: Uuid,
  volume_ml: Type.Number({ exclusiveMinimum: 0 }),
  target_flow_ml_min: Type.Optional(Type.Number({ exclusiveMinimum: 0 })) }, { additionalProperties: false });
export type TitrationSegmentRequest = DeepReadonly<Static<typeof TitrationSegmentRequestSchema>>;
export type AppliedSegmentSpeed = Readonly<{ speed_raw: number; applied_flow_ml_min: number }>;
export type TitrationSegmentIdentity = Readonly<{ unit_id: string; operation_id: string }>;
export type TitrationSegmentWriteInput = Readonly<{
  request: TitrationSegmentRequest; execution_identity: TitrationSegmentIdentity; commit_id: string; now_ms: number;
}>;
export type SavedTitrationSegment = DeepReadonly<{
  reserve: { commit: SimulationTitrationSegmentReserveDraft; receipt: DurableReceipt };
  settle: { commit: SimulationTitrationSegmentSettleDraft; receipt: DurableReceipt } | null;
}>;
