import { createHash } from "node:crypto";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { SimulationBusinessDraft } from "../../../../contracts/src/simulation-commit.js";
import { FinalReviewOutcome, TitrationLifecycleOperation } from "../../../../contracts/src/titration-lifecycle-commit.js";
import type { VisionBinding } from "../../../../contracts/src/vision-session.js";
import { canonicalJson } from "./canonical-json.js";
import { visionScope } from "../../domain/vision-binding.js";

const requestFields = {
  [TitrationLifecycleOperation.ResolveFinalReview]: ["start_event_id", "final_review_id", "outcome", "pause_id", "now_ms"],
  [TitrationLifecycleOperation.CheckResidue]: ["endpoint_event_id", "pause_id", "now_ms"],
  [TitrationLifecycleOperation.Complete]: ["endpoint_event_id", "now_ms"],
} as const;

export type RequestOperation = keyof typeof requestFields;
function hasRequestHash(operation: TitrationLifecycleOperation): operation is RequestOperation {
  return Object.hasOwn(requestFields, operation);
}

export function titrationRequestHash(operation: RequestOperation, operation_id: string, input: object, binding?: VisionBinding): string {
  const fields = Object.fromEntries(requestFields[operation].map(key => [key, Reflect.get(input, key)]));
  const request = { operation, operation_id, ...fields, ...(binding && { binding: visionScope(binding) }) };
  return createHash("sha256").update(canonicalJson(request)).digest("hex");
}

export function recordedRequestHash(draft: SimulationBusinessDraft): string | undefined {
  if (draft.event_type !== JournalEventType.TitrationLifecycleCommitted || !hasRequestHash(draft.payload.operation)) return undefined;
  const payload = draft.payload;
  const binding = payload.operation === TitrationLifecycleOperation.ResolveFinalReview && payload.outcome !== FinalReviewOutcome.Timeout ? payload.binding : undefined;
  return titrationRequestHash(draft.payload.operation, draft.correlation.operation_id, payload, binding);
}
