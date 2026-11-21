import type { DeepReadonly } from "./common.js";
import type { DurableReceipt } from "./journal.js";
import type { TitrationRefillDraft } from "./titration-lifecycle-commit.js";
import type { TitrationSegmentRequest } from "./titration-segment.js";

export type TitrationRefillWriteInput = Readonly<{
  request: TitrationSegmentRequest; commit_id: string; operation_id: string; transfer_node_id: string; now_ms: number;
}>;
export type SavedTitrationRefill = DeepReadonly<{ segment_accepted: false; commit: TitrationRefillDraft; receipt: DurableReceipt }>;
export function titrationRefillSettlementKey(request_id: string): string { return `titration/request/${request_id}/refill`; }
