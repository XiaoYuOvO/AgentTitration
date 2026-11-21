import { TitrationInspectionDraftSchema, TitrationLifecycleOperation } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationInspectionDraft } from "../../../../../contracts/src/titration-lifecycle-commit.js";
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
import { TitrationInspectionError, initialTitrationProgress } from "../../actions/titration-inspection-context.js";
import type { TitrationInspectionInput } from "../../actions/titration-inspection-context.js";
import { inspectTitration } from "../../actions/titration-inspection.js";
import type { TitrationInspectionDecision } from "../../actions/titration-inspection.js";

export type TitrationInspectionCommitInput = TitrationInspectionInput & Readonly<{ now_ms: number }>;
export type TitrationInspectionCommitIdentity = Readonly<{
  commit_id: string; operation_id: string; parent_node_id: string; vision_session_id: string; pause_id: string; correlation: Correlation;
}>;
function check(condition: boolean): asserts condition { if (!condition) throw new TitrationInspectionError(); }
function next(value: number): number { check(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER); return value + 1; }
const validCommit = createValidator(TitrationInspectionDraftSchema);
function timestamp(task: SimulationTaskEntity, now_ms: number): string {
  const created = Date.parse(task.value.created_at), updated = Date.parse(task.value.updated_at), started = task.value.started_at, now = new Date(now_ms);
  check(Number.isSafeInteger(now_ms) && Number.isFinite(now.getTime()) && created <= updated && updated <= now_ms);
  check(started === null || (created <= Date.parse(started) && Date.parse(started) <= updated)); return now.toISOString();
}
function runningTask(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, identity: TitrationInspectionCommitIdentity, now: string): SimulationTaskEntity {
  const value = task.value;
  check(value.status === TaskStatus.Accepted || value.status === TaskStatus.Running);
  check(value.pause === null && value.inflight_unit === null && !value.cancel_intent && value.finished_at === null);
  if (value.status === TaskStatus.Accepted) check(value.action_index === 0 && value.started_at === null && value.progress === null);
  else check(value.started_at !== null);
  const progress = initialTitrationProgress(definition, { action_id: definition.action_ids[value.action_index]!, action_index: value.action_index,
    node_id: identity.parent_node_id, vision_session_id: identity.vision_session_id }, value.plan_revision);
  check(value.progress === null || sameValue(value.progress, progress));
  return { ...task, value: { ...value, status: TaskStatus.Running, started_at: value.started_at ?? now, progress } };
}
function pause(decision: Extract<TitrationInspectionDecision, { kind: ActionDecisionKind.Pause }>, pause_id: string): TaskPause {
  const fields = { pause_id, action_id: decision.next_progress.action_id, reason: decision.reason, required_items: [], reconciliation_id: null };
  return decision.locked ? { ...fields, locked: true, allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] }
    : { ...fields, locked: false, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] };
}
export function prepareTitrationInspectionCommit(input: TitrationInspectionCommitInput, identity: TitrationInspectionCommitIdentity): TitrationInspectionDraft {
  const definition = ValidatedTaskDefinition.create(input.task); check(definition !== undefined);
  const task = definition.current(input.task); check(task !== undefined);
  const now = timestamp(task, input.now_ms), running = runningTask(task, definition, identity, now);
  const decision = inspectTitration({ task: running, device: input.device }, definition), paused = decision.kind === ActionDecisionKind.Pause ? pause(decision, identity.pause_id) : null;
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validCommit({ event_type: JournalEventType.TitrationLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: task.entity_id, action_id: decision.next_progress.action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [],
    payload: { operation: TitrationLifecycleOperation.Inspect, action_result: null, device_id: input.device.entity_id, expected_device_version: input.device.version,
      parent_node_id: identity.parent_node_id, vision_session_id: identity.vision_session_id, pause_id: identity.pause_id, now_ms: input.now_ms },
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: { ...task, version: next(task.version), value: {
      ...running.value, status: paused === null ? TaskStatus.Running : TaskStatus.Paused, pause: paused, progress: decision.next_progress, updated_at: now,
      task_version: next(task.value.task_version), progress_seq: sameValue(task.value.progress, decision.next_progress) ? task.value.progress_seq : next(task.value.progress_seq),
    } } }] });
  check(checked.valid); return immutableCopy(checked.value);
}
