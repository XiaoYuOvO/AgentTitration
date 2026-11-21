import { DropwiseInspectionDraftSchema, DropwiseLifecycleOperation } from "../../../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DropwiseInspectionDraft } from "../../../../../contracts/src/dropwise-lifecycle-commit.js";
import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import { EntityKind } from "../../../../../contracts/src/common.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskAllowedOperation, TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { TaskPause } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DropwiseInspectionError, initialDropwiseProgress } from "../../actions/dropwise-inspection-context.js";
import type { DropwiseInspectionInput } from "../../actions/dropwise-inspection-context.js";
import { inspectDropwise } from "../../actions/dropwise-inspection.js";
import type { DropwiseInspectionDecision } from "../../actions/dropwise-inspection.js";

export type DropwiseInspectionCommitInput = DropwiseInspectionInput & Readonly<{ now_ms: number }>;
export type DropwiseInspectionCommitIdentity = Readonly<{ commit_id: string; operation_id: string; parent_node_id: string; pause_id: string; correlation: Correlation }>;
function check(condition: boolean): asserts condition { if (!condition) throw new DropwiseInspectionError(); }
function next(value: number): number { check(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER); return value + 1; }
const validCommit = createValidator(DropwiseInspectionDraftSchema);
function timestamp(task: SimulationTaskEntity, now_ms: number): string {
  const created = Date.parse(task.value.created_at), updated = Date.parse(task.value.updated_at), started = task.value.started_at, now = new Date(now_ms);
  check(Number.isSafeInteger(now_ms) && Number.isFinite(now.getTime()) && created <= updated && updated <= now_ms);
  check(started === null || (created <= Date.parse(started) && Date.parse(started) <= updated)); return now.toISOString();
}
function runningTask(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, parent_node_id: string, now: string): SimulationTaskEntity {
  const value = task.value;
  check(value.status === TaskStatus.Accepted || value.status === TaskStatus.Running);
  check(value.pause === null && value.inflight_unit === null && !value.cancel_intent && value.finished_at === null);
  if (value.status === TaskStatus.Accepted) check(value.action_index === 0 && value.started_at === null && value.progress === null);
  else check(value.started_at !== null);
  const progress = initialDropwiseProgress(definition, value.action_index, parent_node_id);
  check(value.progress === null || sameValue(value.progress, progress));
  return { ...task, value: { ...value, status: TaskStatus.Running, started_at: value.started_at ?? now, progress } };
}
function pause(decision: Extract<DropwiseInspectionDecision, { kind: ActionDecisionKind.Pause }>, pause_id: string): TaskPause {
  const fields = { pause_id, action_id: decision.next_progress.action_id, reason: decision.reason, required_items: [], reconciliation_id: null };
  return decision.locked ? { ...fields, locked: true, allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] }
    : { ...fields, locked: false, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] };
}
export function prepareDropwiseInspectionCommit(input: DropwiseInspectionCommitInput, identity: DropwiseInspectionCommitIdentity): DropwiseInspectionDraft {
  const definition = ValidatedTaskDefinition.create(input.task); check(definition !== undefined);
  const task = definition.current(input.task); check(task !== undefined);
  const now = timestamp(task, input.now_ms), running = runningTask(task, definition, identity.parent_node_id, now);
  const decision = inspectDropwise({ task: running, device: input.device }, definition), paused = decision.kind === ActionDecisionKind.Pause ? pause(decision, identity.pause_id) : null;
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validCommit({ event_type: JournalEventType.DropwiseLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: task.entity_id, action_id: decision.next_progress.action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [],
    payload: { operation: DropwiseLifecycleOperation.Inspect, action_result: null, device_id: input.device.entity_id, expected_device_version: input.device.version,
      parent_node_id: identity.parent_node_id, pause_id: identity.pause_id, now_ms: input.now_ms },
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: { ...task, version: next(task.version), value: {
      ...running.value, status: paused === null ? TaskStatus.Running : TaskStatus.Paused, pause: paused, progress: decision.next_progress, updated_at: now,
      task_version: next(task.value.task_version), progress_seq: sameValue(task.value.progress, decision.next_progress) ? task.value.progress_seq : next(task.value.progress_seq),
    } } }] });
  check(checked.valid); return immutableCopy(checked.value);
}
