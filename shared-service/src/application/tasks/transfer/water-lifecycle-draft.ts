import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { WaterBatchDraftSchema, WaterIntakeDraftSchema, WaterCompletionDraftSchema, WaterLifecycleOperation } from "../../../../../contracts/src/water-lifecycle-commit.js";
import type { WaterBatchDraft, WaterIntakeDraft, WaterCompletionDraft } from "../../../../../contracts/src/water-lifecycle-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { prepareWaterBatch } from "./water-batch-transition.js";
import { prepareWaterIntake } from "./water-intake-preparation.js";
import type { WaterIntakeInput } from "./water-intake-context.js";
import { completeWaterTask } from "./water-completion-transition.js";
import { initialWaterProgress } from "./water-lifecycle-context.js";
import { WaterBatchDecisionKind, requireWaterLifecycle as check, WaterLifecycleErrorCode as Code } from "./water-lifecycle-types.js";
import type { WaterLifecycleInput } from "./water-lifecycle-types.js";

type Identity = Readonly<{ commit_id: string; operation_id: string; correlation: Correlation }>;
export type WaterBatchCommitIdentity = Identity & Readonly<{ parent_node_id: string; transfer_node_id: string }>;
export type WaterCompletionCommitIdentity = Identity & Readonly<{ completion_event_id: string; position_operation_id: string; position_commit_id: string }>;
export type WaterBatchCommitDecision = Readonly<{ kind: WaterBatchDecisionKind.Prepared; draft: WaterBatchDraft }>
  | Readonly<{ kind: WaterBatchDecisionKind.IntakeRequired }>;
const validPrepare = createValidator(WaterBatchDraftSchema), validIntake = createValidator(WaterIntakeDraftSchema), validComplete = createValidator(WaterCompletionDraftSchema);
function correlation(input: WaterLifecycleInput, identity: Identity) {
  const action_id = input.task.value.action_ids[input.task.value.action_index]; check(action_id !== undefined);
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  return { ...trace, task_id: input.task.entity_id, action_id, operation_id: identity.operation_id };
}
function batchTask(input: WaterLifecycleInput, identity: WaterBatchCommitIdentity) {
  const definition = ValidatedTaskDefinition.create(input.task); check(definition !== undefined);
  let current = definition.current(input.task); check(current !== undefined);
  if (current.value.status === TaskStatus.Accepted) {
    check(current.value.progress === null && current.value.started_at === null);
    const started = new Date(input.now_ms); check(Number.isSafeInteger(input.now_ms) && Number.isFinite(started.getTime()) && input.now_ms >= Date.parse(current.value.created_at));
    current = { ...current, value: { ...current.value, status: TaskStatus.Running, started_at: started.toISOString() } };
  }
  const task = current.value.progress === null ? { ...current, value: { ...current.value,
    progress: initialWaterProgress(definition, current.value.action_index, identity.parent_node_id) } } : current;
  check(task.value.progress?.node_id === identity.parent_node_id, Code.InvalidIdentity); return task;
}
export function prepareWaterBatchCommit(input: WaterLifecycleInput, identity: WaterBatchCommitIdentity): WaterBatchCommitDecision {
  const decision = prepareWaterBatch({ ...input, task: batchTask(input, identity) }, identity.transfer_node_id);
  if (decision.kind === WaterBatchDecisionKind.IntakeRequired) return decision;
  const transition = decision.transition;
  const checked = validPrepare({ event_type: JournalEventType.WaterLifecycleCommitted, commit_id: identity.commit_id, correlation: correlation(input, identity),
    input_event_ids: [], settlement_keys: [], changes: transition.changes, payload: { operation: WaterLifecycleOperation.Prepare, action_result: null,
      device_id: transition.device_id, expected_device_version: transition.expected_device_version, parent_node_id: identity.parent_node_id,
      transfer_node_id: identity.transfer_node_id, now_ms: transition.now_ms } });
  check(checked.valid); return immutableCopy({ kind: WaterBatchDecisionKind.Prepared, draft: checked.value });
}
export function prepareWaterIntakeCommit(input: WaterIntakeInput, identity: WaterBatchCommitIdentity): WaterIntakeDraft {
  const transition = prepareWaterIntake({ ...input, task: batchTask(input, identity) }, identity.transfer_node_id);
  const checked = validIntake({ event_type: JournalEventType.WaterLifecycleCommitted, commit_id: identity.commit_id, correlation: correlation(input, identity),
    input_event_ids: [], settlement_keys: [], changes: transition.changes, payload: { operation: WaterLifecycleOperation.PrepareIntake, action_result: null,
      device_id: transition.device_id, expected_device_version: transition.expected_device_version, inventory_id: transition.inventory_id,
      expected_inventory_version: transition.expected_inventory_version, parent_node_id: identity.parent_node_id,
      transfer_node_id: identity.transfer_node_id, now_ms: transition.now_ms } });
  check(checked.valid); return immutableCopy(checked.value);
}
export function completeWaterTaskCommit(input: WaterLifecycleInput, identity: WaterCompletionCommitIdentity): WaterCompletionDraft {
  const transition = completeWaterTask(input, identity.completion_event_id);
  const checked = validComplete({ event_type: JournalEventType.WaterLifecycleCommitted, commit_id: identity.commit_id, correlation: correlation(input, identity),
    input_event_ids: [], settlement_keys: [], changes: transition.changes, payload: { operation: WaterLifecycleOperation.Complete,
      device_id: input.device.entity_id, expected_device_version: input.device.version, now_ms: transition.now_ms, action_result: transition.action_result,
      completion_event_id: identity.completion_event_id, position_operation_id: identity.position_operation_id, position_commit_id: identity.position_commit_id } });
  check(checked.valid); return immutableCopy(checked.value);
}
