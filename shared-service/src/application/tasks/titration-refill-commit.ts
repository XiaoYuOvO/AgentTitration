import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { SimulationBusinessCommit } from "../../../../contracts/src/simulation-commit.js";
import { TitrationRefillCommitSchema, TitrationLifecycleOperation } from "../../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationRefillCommit } from "../../../../contracts/src/titration-lifecycle-commit.js";
import { TitrationRefillWriteSchema, titrationRefillSettlementKey } from "../../../../contracts/src/titration-refill.js";
import type { TitrationRefillWriteInput } from "../../../../contracts/src/titration-refill.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { requireTitrationIntake as check, TitrationIntakeErrorCode as Code } from "./titration-intake-context.js";
import { prepareTitrationRefill } from "./titration-refill-preparation.js";
import type { TitrationRefillInput } from "./titration-refill-preparation.js";

const validWrite = createValidator(TitrationRefillWriteSchema), validCommit = createValidator(TitrationRefillCommitSchema);
export function isTitrationRefill(draft: SimulationBusinessCommit): draft is TitrationRefillCommit {
  return draft.event_type === JournalEventType.TitrationLifecycleCommitted && draft.payload.operation === TitrationLifecycleOperation.PrepareRefill;
}
export function prepareTitrationRefillCommit(input: TitrationRefillInput, identity: TitrationRefillWriteInput): TitrationRefillCommit {
  check(validWrite(identity).valid && sameValue(identity.request, input.request), Code.InvalidIdentity);
  const prepared = prepareTitrationRefill(input, identity.transfer_node_id), request = prepared.request;
  const checked = validCommit({ event_type: JournalEventType.TitrationLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { task_id: request.task_id, action_id: request.action_id, vision_session_id: request.vision_session_id,
      request_id: request.request_id, logical_operation_id: request.logical_operation_id, operation_id: identity.operation_id },
    input_event_ids: [input.window.receipt.event_id], settlement_keys: [titrationRefillSettlementKey(request.request_id)], changes: prepared.changes,
    payload: { operation: TitrationLifecycleOperation.PrepareRefill, action_result: null, segment_accepted: false, request, binding: prepared.binding,
      window_commit_id: prepared.window_commit_id, device_id: prepared.device_id, expected_device_version: prepared.expected_device_version,
      inventory_id: prepared.inventory_id, expected_inventory_version: prepared.expected_inventory_version, transfer_node_id: identity.transfer_node_id, now_ms: prepared.now_ms } });
  check(checked.valid, Code.InvalidIdentity); return immutableCopy(checked.value);
}
