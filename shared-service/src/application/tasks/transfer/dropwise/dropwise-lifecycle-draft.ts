import { DropwiseIntakeDraftSchema, DropwiseTargetDraftSchema, DropwiseBatchFinishDraftSchema, DropwiseNextPortionDraftSchema, DropwiseLifecycleOperation } from "../../../../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DropwiseIntakeDraft, DropwiseTargetDraft, DropwiseBatchFinishDraft, DropwiseNextPortionDraft } from "../../../../../../contracts/src/dropwise-lifecycle-commit.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { prepareDropwiseNextPortion } from "./dropwise-next-portion.js";
import { prepareDropwiseBatchFinish } from "./dropwise-batch-finish.js";
import type { DropwiseBatchInput } from "./dropwise-batch-context.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../../contracts/src/journal-schema.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { requireDropwiseIntake as check, DropwiseIntakeErrorCode as Code } from "../../../actions/dropwise/index.js";
import type { DropwiseIntakeInput } from "./dropwise-intake-context.js";
import { prepareDropwiseIntake } from "./dropwise-intake-preparation.js";
import { prepareDropwiseTarget } from "./dropwise-target-preparation.js";
import type { DropwiseTargetInput } from "./dropwise-target-context.js";

export type DropwiseIntakeCommitIdentity = Readonly<{ commit_id: string; operation_id: string; parent_node_id: string; transfer_node_id: string; correlation: Correlation }>;
export type DropwiseBatchCommitIdentity = DropwiseIntakeCommitIdentity & Readonly<{ clean_node_id: string | null }>;
export type DropwiseNextPortionCommitIdentity = Omit<DropwiseIntakeCommitIdentity, "transfer_node_id">;
const validate = createValidator(DropwiseIntakeDraftSchema), validTarget = createValidator(DropwiseTargetDraftSchema), validBatch = createValidator(DropwiseBatchFinishDraftSchema), validNextPortion = createValidator(DropwiseNextPortionDraftSchema);
export function prepareDropwiseIntakeCommit(input: DropwiseIntakeInput, identity: DropwiseIntakeCommitIdentity): DropwiseIntakeDraft {
  check(input.task.value.progress?.node_id === identity.parent_node_id, Code.InvalidIdentity);
  const transition = prepareDropwiseIntake(input, identity.transfer_node_id), action_id = input.task.value.action_ids[input.task.value.action_index]; check(action_id !== undefined);
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validate({ event_type: JournalEventType.DropwiseLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: input.task.entity_id, action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [], changes: transition.changes,
    payload: { operation: DropwiseLifecycleOperation.PrepareIntake, action_result: null, device_id: transition.device_id, expected_device_version: transition.expected_device_version,
      inventory_id: transition.inventory_id, expected_inventory_version: transition.expected_inventory_version, parent_node_id: identity.parent_node_id,
      transfer_node_id: identity.transfer_node_id, now_ms: transition.now_ms } });
  check(checked.valid, Code.InvalidIdentity); return immutableCopy(checked.value);
}
export function prepareDropwiseNextPortionCommit(input: DropwiseBatchInput, identity: DropwiseNextPortionCommitIdentity): DropwiseNextPortionDraft {
  check(input.task.value.progress?.node_id === identity.parent_node_id, Code.InvalidIdentity);
  const transition = prepareDropwiseNextPortion(input), action_id = input.task.value.action_ids[input.task.value.action_index]; check(action_id !== undefined);
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validNextPortion({ event_type: JournalEventType.DropwiseLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: input.task.entity_id, action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [], changes: transition.changes,
    payload: { operation: DropwiseLifecycleOperation.PrepareNextPortion, action_result: null, device_id: transition.device_id,
      expected_device_version: transition.expected_device_version, parent_node_id: identity.parent_node_id, now_ms: transition.now_ms } });
  check(checked.valid, Code.InvalidIdentity); return immutableCopy(checked.value);
}
export function prepareDropwiseBatchFinishCommit(input: DropwiseBatchInput, identity: DropwiseBatchCommitIdentity): DropwiseBatchFinishDraft {
  const actionProgress = input.task.value.progress;
  check(actionProgress?.action === ActionType.Dropwise && !actionProgress.completed && actionProgress.node_id === identity.parent_node_id
    && actionProgress.transfer_progress?.node_id === identity.transfer_node_id, Code.InvalidIdentity);
  const transition = prepareDropwiseBatchFinish(input, identity.clean_node_id), action_id = input.task.value.action_ids[input.task.value.action_index]; check(action_id !== undefined);
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validBatch({ event_type: JournalEventType.DropwiseLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: input.task.entity_id, action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [], changes: transition.changes,
    payload: { operation: DropwiseLifecycleOperation.FinishBatch, action_result: null, device_id: transition.device_id, expected_device_version: transition.expected_device_version,
      parent_node_id: identity.parent_node_id, transfer_node_id: identity.transfer_node_id, clean_node_id: identity.clean_node_id, now_ms: transition.now_ms } });
  check(checked.valid, Code.InvalidIdentity); return immutableCopy(checked.value);
}
export function prepareDropwiseTargetCommit(input: DropwiseTargetInput, identity: DropwiseIntakeCommitIdentity): DropwiseTargetDraft {
  check(input.task.value.progress?.node_id === identity.parent_node_id, Code.InvalidIdentity);
  const transition = prepareDropwiseTarget(input, identity.transfer_node_id), action_id = input.task.value.action_ids[input.task.value.action_index]; check(action_id !== undefined);
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validTarget({ event_type: JournalEventType.DropwiseLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: input.task.entity_id, action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [], changes: transition.changes,
    payload: { operation: DropwiseLifecycleOperation.PrepareTarget, action_result: null, device_id: transition.device_id, expected_device_version: transition.expected_device_version,
      parent_node_id: identity.parent_node_id, transfer_node_id: identity.transfer_node_id, now_ms: transition.now_ms } });
  check(checked.valid, Code.InvalidIdentity); return immutableCopy(checked.value);
}
