import { AddIntakeDraftSchema, AddTargetDraftSchema, AddBatchFinishDraftSchema, AddLifecycleOperation } from "../../../../../../contracts/src/add-lifecycle-commit.js";
import type { AddIntakeDraft, AddTargetDraft, AddBatchFinishDraft } from "../../../../../../contracts/src/add-lifecycle-commit.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { requireAddIntake as check, AddIntakeErrorCode as Code } from "../../../actions/add/index.js";
import type { AddIntakeInput } from "./add-intake-context.js";
import { prepareAddIntake } from "./add-intake-preparation.js";
import { prepareAddTarget } from "./add-target-preparation.js";
import type { AddTargetInput } from "./add-target-context.js";

import { prepareAddBatchFinish } from "./add-batch-finish.js";
import type { AddBatchInput } from "./add-batch-context.js";

export type AddBatchCommitIdentity = AddIntakeCommitIdentity & Readonly<{ clean_node_id: string | null }>;
export type AddIntakeCommitIdentity = Readonly<{ commit_id: string; operation_id: string; parent_node_id: string; transfer_node_id: string; correlation: Correlation }>;
const validate = createValidator(AddIntakeDraftSchema), validTarget = createValidator(AddTargetDraftSchema), validBatch = createValidator(AddBatchFinishDraftSchema);
export function prepareAddIntakeCommit(input: AddIntakeInput, identity: AddIntakeCommitIdentity): AddIntakeDraft {
  check(input.task.value.progress?.node_id === identity.parent_node_id, Code.InvalidIdentity);
  const transition = prepareAddIntake(input, identity.transfer_node_id), action_id = input.task.value.action_ids[input.task.value.action_index];
  check(action_id !== undefined);
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validate({ event_type: JournalEventType.AddLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: input.task.entity_id, action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [], changes: transition.changes,
    payload: { operation: AddLifecycleOperation.PrepareIntake, action_result: null, device_id: transition.device_id, expected_device_version: transition.expected_device_version,
      inventory_id: transition.inventory_id, expected_inventory_version: transition.expected_inventory_version, parent_node_id: identity.parent_node_id,
      transfer_node_id: identity.transfer_node_id, now_ms: transition.now_ms } });
  check(checked.valid, Code.InvalidIdentity); return immutableCopy(checked.value);
}
export function prepareAddBatchFinishCommit(input: AddBatchInput, identity: AddBatchCommitIdentity): AddBatchFinishDraft {
  check(input.task.value.progress?.node_id === identity.parent_node_id, Code.InvalidIdentity);
  const actionProgress = input.task.value.progress;
  check(actionProgress?.action === ActionType.Add && !actionProgress.completed && actionProgress.transfer_progress?.node_id === identity.transfer_node_id, Code.InvalidIdentity);
  const transition = prepareAddBatchFinish(input, identity.clean_node_id), action_id = input.task.value.action_ids[input.task.value.action_index]; check(action_id !== undefined);
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validBatch({ event_type: JournalEventType.AddLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: input.task.entity_id, action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [], changes: transition.changes,
    payload: { operation: AddLifecycleOperation.FinishBatch, action_result: null, device_id: transition.device_id, expected_device_version: transition.expected_device_version,
      parent_node_id: identity.parent_node_id, transfer_node_id: identity.transfer_node_id, clean_node_id: identity.clean_node_id, now_ms: transition.now_ms } });
  check(checked.valid, Code.InvalidIdentity); return immutableCopy(checked.value);
}
export function prepareAddTargetCommit(input: AddTargetInput, identity: AddIntakeCommitIdentity): AddTargetDraft {
  check(input.task.value.progress?.node_id === identity.parent_node_id, Code.InvalidIdentity);
  const transition = prepareAddTarget(input, identity.transfer_node_id), action_id = input.task.value.action_ids[input.task.value.action_index];
  check(action_id !== undefined);
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validTarget({ event_type: JournalEventType.AddLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: input.task.entity_id, action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [], changes: transition.changes,
    payload: { operation: AddLifecycleOperation.PrepareTarget, action_result: null, device_id: transition.device_id, expected_device_version: transition.expected_device_version,
      parent_node_id: identity.parent_node_id, transfer_node_id: identity.transfer_node_id, now_ms: transition.now_ms } });
  check(checked.valid, Code.InvalidIdentity); return immutableCopy(checked.value);
}
