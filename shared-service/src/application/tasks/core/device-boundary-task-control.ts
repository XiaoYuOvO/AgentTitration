import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../../contracts/src/task-commit.js";
import type { TaskBusinessDraft } from "../../../../../contracts/src/task-commit.js";
import type { LocalTaskOperation } from "../../../../../contracts/src/task-runtime-schema.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { TaskPause } from "../../../../../contracts/src/task-state.js";
import type { TaskControlOperation } from "../../../../../contracts/src/task-control.js";
import { immutableCopy } from "../../../domain/collections.js";
import { checkLocal, LocalTaskTransitionErrorCode as Code, validLocalTime } from "../actions/local-task-context.js";
import { nextPositionVersion } from "../primitives/position-transition-support.js";

type Operation = Extract<LocalTaskOperation, { kind: TaskControlOperation }>;
type Control = Extract<TaskBusinessDraft, { event_type: JournalEventType.TaskControlCommitted }>;
type Identity = Readonly<{ commit_id: string; now_ms: number; correlation: Correlation & { operation_id: string } }>;
export type DeviceBoundary = Readonly<{ action: ActionType; unit(task: SimulationTaskEntity): { unit_id: string } | null;
  paused(task: SimulationTaskEntity): boolean; idle?(task: SimulationTaskEntity): boolean }>;

export function isManualBoundaryPause(task: SimulationTaskEntity, action: ActionType): boolean {
  const { status, progress, inflight_unit, pause } = task.value;
  if (status !== TaskStatus.Paused || inflight_unit !== null || pause?.locked !== false || pause.reason !== PauseReason.ManualPause) return false;
  return progress?.action === action && progress.pending_unit_id === null && progress.action_id === pause.action_id;
}
function update(task: SimulationTaskEntity, now: string, status: TaskStatus, pause: TaskPause | null): SimulationTaskEntity {
  const cancelled = status === TaskStatus.Cancelled;
  return { ...task, version: nextPositionVersion(task.version), value: { ...task.value, status, pause,
    cancel_intent: cancelled || status === TaskStatus.Cancelling, finished_at: cancelled ? now : null,
    task_version: nextPositionVersion(task.value.task_version), updated_at: now } };
}
export function manualBoundaryPause(pause_id: string, action_id: string): TaskPause {
  return { pause_id, action_id, reason: PauseReason.ManualPause, locked: false, reconciliation_id: null,
    allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel], required_items: [] };
}
export function deviceBoundarySettlement(reserved: SimulationTaskEntity, current: SimulationTaskEntity): TaskStatus.Running | TaskStatus.Paused | TaskStatus.Cancelled | null {
  if (matchesPublishedEntity(current, reserved)) return TaskStatus.Running;
  const { status, pause, updated_at } = current.value, now = Date.parse(updated_at);
  const action_id = reserved.value.action_ids[reserved.value.action_index];
  if (!validLocalTime(now) || now < Date.parse(reserved.value.updated_at) || !action_id) return null;
  if (status === TaskStatus.Pausing && pause && matchesPublishedEntity(current, update(reserved, updated_at, status, manualBoundaryPause(pause.pause_id, action_id)))) return TaskStatus.Paused;
  if (status === TaskStatus.Cancelling && matchesPublishedEntity(current, update(reserved, updated_at, status, null))) return TaskStatus.Cancelled;
  return null;
}
type OperationOf<K extends TaskControlOperation> = Extract<Operation, { kind: K }>;
abstract class BoundaryControl<K extends TaskControlOperation> {
  abstract apply(scope: DeviceBoundary, task: SimulationTaskEntity, now: string, action_id: string, operation: OperationOf<K>): SimulationTaskEntity;
}
class PauseBoundary extends BoundaryControl<TaskCommitOperation.Pause> {
  override apply(scope: DeviceBoundary, task: SimulationTaskEntity, now: string, action_id: string, operation: OperationOf<TaskCommitOperation.Pause>) {
    const pause = manualBoundaryPause(operation.pause_id, action_id);
    if (scope.idle?.(task)) return update(task, now, TaskStatus.Paused, pause);
    checkLocal(task.value.status === TaskStatus.Running && scope.unit(task) !== null, Code.InvalidState);
    return update(task, now, TaskStatus.Pausing, pause);
  }
}
class ResumeBoundary extends BoundaryControl<TaskCommitOperation.Resume> {
  override apply(scope: DeviceBoundary, task: SimulationTaskEntity, now: string) {
    checkLocal(scope.paused(task), Code.InvalidState);
    return update(task, now, TaskStatus.Running, null);
  }
}
class CancelBoundary extends BoundaryControl<TaskCommitOperation.Cancel> {
  override apply(scope: DeviceBoundary, task: SimulationTaskEntity, now: string) {
    if (scope.paused(task) || scope.idle?.(task)) return update(task, now, TaskStatus.Cancelled, null);
    checkLocal(task.value.status === TaskStatus.Running && scope.unit(task) !== null, Code.InvalidState);
    return update(task, now, TaskStatus.Cancelling, null);
  }
}
const handlers: { readonly [K in TaskControlOperation]: BoundaryControl<K> } = Object.freeze({
  [TaskCommitOperation.Pause]: new PauseBoundary(), [TaskCommitOperation.Resume]: new ResumeBoundary(), [TaskCommitOperation.Cancel]: new CancelBoundary(),
});
function dispatch<K extends TaskControlOperation>(kind: K, scope: DeviceBoundary, task: SimulationTaskEntity, now: string, action_id: string, operation: OperationOf<K>) {
  return handlers[kind].apply(scope, task, now, action_id, operation);
}
export function deviceBoundaryControl(scope: DeviceBoundary) {
  return (task: SimulationTaskEntity, operation: Operation, identity: Identity): Control => {
    const { value } = task, { correlation, now_ms, commit_id } = identity;
    const action_id = value.action_ids[value.action_index], unit = scope.unit(task);
    checkLocal(value.task_version === operation.expected_task_version, Code.VersionConflict);
    checkLocal(action_id !== undefined && value.plan.move_list[value.action_index]?.action === scope.action
      && !value.cancel_intent && value.finished_at === null, Code.InvalidState);
    checkLocal(validLocalTime(now_ms) && now_ms >= Date.parse(value.updated_at), Code.InvalidTime);
    const replacement = dispatch(operation.kind, scope, task, new Date(now_ms).toISOString(), action_id, operation);
    return immutableCopy({ event_type: JournalEventType.TaskControlCommitted, commit_id,
      correlation: { ...correlation, task_id: task.entity_id, action_id, ...(unit ? { unit_id: unit.unit_id } : {}) },
      payload: { operation: operation.kind, phase: null, action_result: null }, input_event_ids: [], settlement_keys: [],
      changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version, replacement }],
    });
  };
}
