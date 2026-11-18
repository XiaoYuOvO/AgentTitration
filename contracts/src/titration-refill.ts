import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import type { DurableReceipt } from "./journal.js";
import { RecoveryInputSchema } from "./recovery-input.js";
import type { TitrationRefillCommit } from "./titration-lifecycle-commit.js";
import { TitrationSegmentRequestSchema } from "./titration-segment.js";

export const TitrationRefillWriteSchema = Type.Object({ request: TitrationSegmentRequestSchema,
  commit_id: Uuid, operation_id: Uuid, transfer_node_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms }, { additionalProperties: false });
export type TitrationRefillWriteInput = DeepReadonly<Static<typeof TitrationRefillWriteSchema>>;
export type SavedTitrationRefill = DeepReadonly<{ segment_accepted: false; draft: TitrationRefillCommit; receipt: DurableReceipt }>;
export function titrationRefillSettlementKey(request_id: string): string { return `titration/request/${request_id}/refill`; }
