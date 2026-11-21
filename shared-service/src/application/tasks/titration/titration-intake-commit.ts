import { TitrationIntakeDraftSchema, TitrationLifecycleOperation } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationIntakeDraft } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { requireTitrationIntake as check, TitrationIntakeErrorCode as Code } from "./titration-intake-context.js";
import type { TitrationIntakeInput } from "./titration-intake-context.js";
import { prepareTitrationIntake } from "./titration-intake-preparation.js";

export type TitrationIntakeCommitIdentity = Readonly<{
  commit_id: string; operation_id: string; parent_node_id: string; transfer_node_id: string; correlation: Correlation;
}>;
const validate = createValidator(TitrationIntakeDraftSchema);
export function prepareTitrationIntakeCommit(input: TitrationIntakeInput, identity: TitrationIntakeCommitIdentity): TitrationIntakeDraft {
  check(input.task.value.progress?.node_id === identity.parent_node_id, Code.InvalidIdentity);
  const transition = prepareTitrationIntake(input, identity.transfer_node_id), action_id = input.task.value.action_ids[input.task.value.action_index]; check(action_id !== undefined);
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validate({ event_type: JournalEventType.TitrationLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: input.task.entity_id, action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [], changes: transition.changes,
    payload: { operation: TitrationLifecycleOperation.PrepareIntake, action_result: null, device_id: transition.device_id, expected_device_version: transition.expected_device_version,
      inventory_id: transition.inventory_id, expected_inventory_version: transition.expected_inventory_version, parent_node_id: identity.parent_node_id,
      transfer_node_id: identity.transfer_node_id, now_ms: transition.now_ms } });
  check(checked.valid, Code.InvalidIdentity); return immutableCopy(checked.value);
}
