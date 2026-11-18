import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import type { DurableReceipt } from "./journal.js";
import { RecoveryInputSchema } from "./recovery-input.js";
import type { SimulationTitrationSegmentReserveDraft, SimulationTitrationSegmentSettleDraft } from "./simulation-commit.js";

export const TitrationSegmentRequestSchema = Type.Object({ service_instance_id: Uuid, request_id: Uuid, task_id: Uuid,
  action_id: Uuid, vision_session_id: Uuid, plan_revision: PositiveInteger, dose_epoch: Uuid, logical_operation_id: Uuid,
  volume_ml: Type.Number({ exclusiveMinimum: 0 }) }, { additionalProperties: false });
export const TitrationSegmentIdentitySchema = Type.Object({ unit_id: Uuid, operation_id: Uuid }, { additionalProperties: false });
export type TitrationSegmentRequest = DeepReadonly<Static<typeof TitrationSegmentRequestSchema>>;
export type TitrationSegmentIdentity = DeepReadonly<Static<typeof TitrationSegmentIdentitySchema>>;
export const TitrationSegmentWriteSchema = Type.Object({ request: TitrationSegmentRequestSchema,
  execution_identity: TitrationSegmentIdentitySchema, commit_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms }, { additionalProperties: false });
export type TitrationSegmentWriteInput = DeepReadonly<Static<typeof TitrationSegmentWriteSchema>>;
export type SavedTitrationSegment = DeepReadonly<{
  reserve: { draft: SimulationTitrationSegmentReserveDraft; receipt: DurableReceipt };
  settle: { draft: SimulationTitrationSegmentSettleDraft; receipt: DurableReceipt } | null;
}>;
