import { NativeOperation } from "../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import type { TaskBusinessCommit } from "../../../../contracts/src/task-commit.js";
import type { LocalTaskOperation } from "../../../../contracts/src/task-runtime-schema.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../../contracts/src/task-state.js";
import type { TaskPause } from "../../../../contracts/src/task-state.js";
import type { WaitTaskControlOperation } from "../../../../contracts/src/wait-task-control.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { checkLocal, LocalTaskTransitionErrorCode as Code, validLocalTime } from "./local-task-context.js";
import { nextPositionVersion } from "./position-transition-support.js";

type Operation = Extract<LocalTaskOperation, { kind: WaitTaskControlOperation }>;
type Control = Extract<TaskBusinessCommit, { event_type: JournalEventType.TaskControlCommitted }>;
export function shakeActiveHalf(task: SimulationTaskEntity) {
  const { inflight_unit, progress } = task.value;
  if (inflight_unit?.kind !== ExecutionUnitKind.Device || inflight_unit.command.operation !== NativeOperation.RackMove) return null;
  return progress?.action === ActionType.Shake && progress.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}
export function shakePausedHalf(task: SimulationTaskEntity): boolean {
  const { status, progress, inflight_unit, pause } = task.value;
  if (status !== TaskStatus.Paused || inflight_unit !== null || pause?.locked !== false || pause.reason !== PauseReason.ManualPause) return false;
  return progress?.action === ActionType.Shake && progress.pending_unit_id === null && progress.action_id === pause.action_id;
}
function update(task: SimulationTaskEntity, now: string, status: TaskStatus, pause: TaskPause | null): SimulationTaskEntity {
  const cancelled = status === TaskStatus.Cancelled;
  return { ...task, version: nextPositionVersion(task.version), value: { ...task.value, status, pause,
    cancel_intent: cancelled || status === TaskStatus.Cancelling, finished_at: cancelled ? now : null,
    task_version: nextPositionVersion(task.value.task_version), updated_at: now } };
}
function manualPause(pause_id: string, action_id: string): TaskPause {
  return { pause_id, action_id, reason: PauseReason.ManualPause, locked: false, reconciliation_id: null,
    allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel], required_items: [] };
}
export function shakeHalfSettlement(reserved: SimulationTaskEntity, current: SimulationTaskEntity): TaskStatus.Running | TaskStatus.Paused | TaskStatus.Cancelled | null {
  if (sameValue(reserved, current)) return TaskStatus.Running;
  const { status, pause, updated_at } = current.value, now = Date.parse(updated_at);
  const action_id = reserved.value.action_ids[reserved.value.action_index];
  if (!validLocalTime(now) || now < Date.parse(reserved.value.updated_at) || !action_id) return null;
  if (status === TaskStatus.Pausing && pause && sameValue(current, update(reserved, updated_at, status, manualPause(pause.pause_id, action_id)))) return TaskStatus.Paused;
  if (status === TaskStatus.Cancelling && sameValue(current, update(reserved, updated_at, status, null))) return TaskStatus.Cancelled;
  return null;
}
type OperationOf<K extends WaitTaskControlOperation> = Extract<Operation, { kind: K }>;
abstract class ShakeControl<K extends WaitTaskControlOperation> {
  abstract apply(task: SimulationTaskEntity, now: string, action_id: string, operation: OperationOf<K>): SimulationTaskEntity;
}
class PauseHalf extends ShakeControl<TaskCommitOperation.Pause> {
  override apply(task: SimulationTaskEntity, now: string, action_id: string, operation: OperationOf<TaskCommitOperation.Pause>) {
    checkLocal(task.value.status === TaskStatus.Running && shakeActiveHalf(task) !== null, Code.InvalidState);
    return update(task, now, TaskStatus.Pausing, manualPause(operation.pause_id, action_id));
  }
}
class ResumeHalf extends ShakeControl<TaskCommitOperation.Resume> {
  override apply(task: SimulationTaskEntity, now: string) {
    checkLocal(shakePausedHalf(task), Code.InvalidState);
    return update(task, now, TaskStatus.Running, null);
  }
}
class CancelHalf extends ShakeControl<TaskCommitOperation.Cancel> {
  override apply(task: SimulationTaskEntity, now: string) {
    if (shakePausedHalf(task)) return update(task, now, TaskStatus.Cancelled, null);
    checkLocal(task.value.status === TaskStatus.Running && shakeActiveHalf(task) !== null, Code.InvalidState);
    return update(task, now, TaskStatus.Cancelling, null);
  }
}
const handlers: { readonly [K in WaitTaskControlOperation]: ShakeControl<K> } = Object.freeze({
  [TaskCommitOperation.Pause]: new PauseHalf(), [TaskCommitOperation.Resume]: new ResumeHalf(), [TaskCommitOperation.Cancel]: new CancelHalf(),
});
function dispatch<K extends WaitTaskControlOperation>(kind: K, task: SimulationTaskEntity, now: string, action_id: string, operation: OperationOf<K>) {
  return handlers[kind].apply(task, now, action_id, operation);
}
export function prepareShakeTaskControl(task: SimulationTaskEntity, operation: Operation, identity: Readonly<{
  commit_id: string; now_ms: number; correlation: Correlation & { operation_id: string };
}>): Control {
  const { value } = task, { correlation, now_ms, commit_id } = identity;
  const action_id = value.action_ids[value.action_index], unit = shakeActiveHalf(task);
  checkLocal(value.task_version === operation.expected_task_version, Code.VersionConflict);
  checkLocal(action_id !== undefined && value.plan.move_list[value.action_index]?.action === ActionType.Shake
    && !value.cancel_intent && value.finished_at === null, Code.InvalidState);
  checkLocal(validLocalTime(now_ms) && now_ms >= Date.parse(value.updated_at), Code.InvalidTime);
  const replacement = dispatch(operation.kind, task, new Date(now_ms).toISOString(), action_id, operation);
  return immutableCopy({ event_type: JournalEventType.TaskControlCommitted, commit_id,
    correlation: { ...correlation, task_id: task.entity_id, action_id, ...(unit ? { unit_id: unit.unit_id } : {}) },
    payload: { operation: operation.kind, phase: null, action_result: null }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version, replacement }],
  });
}
