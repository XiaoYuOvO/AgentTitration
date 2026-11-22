import { UvStage } from "../../../../../contracts/src/action-progress.js";
import { EntityKind, Uuid } from "../../../../../contracts/src/common.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTask, SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../../contracts/src/task-commit.js";
import type { TaskBusinessDraft } from "../../../../../contracts/src/task-commit.js";
import type { LocalTaskOperation } from "../../../../../contracts/src/task-runtime-schema.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { TaskPause } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { TaskControlOperation } from "../../../../../contracts/src/task-control.js";
import { immutableCopy } from "../../../domain/collections.js";
import { checkLocal, LocalTaskTransitionErrorCode as Code, validLocalTime } from "./local-task-context.js";
import { nextUvVersion } from "./uv-task-reserve.js";

export type UvControlOperation = Extract<LocalTaskOperation, { kind: TaskControlOperation }>;
export type UvControlCommit = Extract<TaskBusinessDraft, { event_type: JournalEventType.TaskControlCommitted }>;
const validateId = createValidator(Uuid);

function manualPause(pause: TaskPause | null, action_id: string): pause is NonNullable<TaskPause> {
  return pause !== null && !pause.locked && pause.reason === PauseReason.ManualPause && pause.action_id === action_id
    && pause.reconciliation_id === null && pause.required_items.length === 0;
}

export function uvActiveUnit(task: SimulationTask) {
  const { inflight_unit: unit, progress, action_index, action_ids } = task;
  if (unit?.kind !== ExecutionUnitKind.Device || unit.command.operation !== NativeOperation.PumpMove || unit.command.params.pump !== DeviceResource.Uv) return null;
  if (progress?.action !== ActionType.Uv || progress.stage !== UvStage.Inspect || progress.action_id !== action_ids[action_index]
    || progress.pending_unit_id !== unit.unit_id || unit.plan_revision !== task.plan_revision) return null;
  return unit;
}

export function uvSettlementStatus(task: SimulationTask, action_id: string): TaskStatus.Succeeded | TaskStatus.Paused | TaskStatus.Cancelled | null {
  if (task.status === TaskStatus.Running && task.pause === null && !task.cancel_intent) return TaskStatus.Succeeded;
  if (task.status === TaskStatus.Pausing && manualPause(task.pause, action_id) && !task.cancel_intent) return TaskStatus.Paused;
  if (task.status === TaskStatus.Cancelling && task.pause === null && task.cancel_intent) return TaskStatus.Cancelled;
  return null;
}

function settledPause(task: SimulationTask, action_id: string, allowed: TaskAllowedOperation): boolean {
  const { progress, pause } = task, budget = task.budgets.find(entry => entry.action_index === task.action_index);
  return task.status === TaskStatus.Paused && task.inflight_unit === null && !task.cancel_intent
    && manualPause(pause, action_id) && pause.allowed_operations.some(operation => operation === allowed)
    && progress?.action === ActionType.Uv && progress.completed && progress.action_id === action_id
    && budget?.action_id === action_id && budget.used_steps === progress.confirmed_steps && budget.reserved_steps === "0";
}

type State = Pick<SimulationTask, "status" | "pause" | "cancel_intent" | "finished_at">;
type OperationOf<K extends TaskControlOperation> = Extract<UvControlOperation, { kind: K }>;
abstract class UvControlHandler<K extends TaskControlOperation> {
  abstract next(task: SimulationTask, action_id: string, now: string, operation: OperationOf<K>): State;
}
class PauseHandler extends UvControlHandler<TaskCommitOperation.Pause> {
  override next(task: SimulationTask, action_id: string, _now: string, operation: OperationOf<TaskCommitOperation.Pause>): State {
    checkLocal(uvActiveUnit(task) !== null && uvSettlementStatus(task, action_id) === TaskStatus.Succeeded, Code.InvalidState);
    checkLocal(validateId(operation.pause_id).valid, Code.InvalidOperation);
    return { status: TaskStatus.Pausing, cancel_intent: false, finished_at: null, pause: {
      pause_id: operation.pause_id, action_id, reason: PauseReason.ManualPause, locked: false,
      allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel], required_items: [], reconciliation_id: null,
    } };
  }
}
class ResumeHandler extends UvControlHandler<TaskCommitOperation.Resume> {
  override next(task: SimulationTask, action_id: string, now: string): State {
    checkLocal(settledPause(task, action_id, TaskAllowedOperation.Resume), Code.InvalidState);
    return { status: TaskStatus.Succeeded, pause: null, cancel_intent: false, finished_at: now };
  }
}
class CancelHandler extends UvControlHandler<TaskCommitOperation.Cancel> {
  override next(task: SimulationTask, action_id: string, now: string): State {
    if (settledPause(task, action_id, TaskAllowedOperation.Cancel)) return { status: TaskStatus.Cancelled, pause: null, cancel_intent: true, finished_at: now };
    const settlement = uvSettlementStatus(task, action_id);
    checkLocal(uvActiveUnit(task) !== null && (settlement === TaskStatus.Succeeded || settlement === TaskStatus.Paused), Code.InvalidState);
    return { status: TaskStatus.Cancelling, pause: null, cancel_intent: true, finished_at: null };
  }
}
const handlers: { readonly [K in TaskControlOperation]: UvControlHandler<K> } = Object.freeze({
  [TaskCommitOperation.Pause]: new PauseHandler(), [TaskCommitOperation.Resume]: new ResumeHandler(), [TaskCommitOperation.Cancel]: new CancelHandler(),
});
export function uvControlState<K extends TaskControlOperation>(kind: K, task: SimulationTask, action_id: string, now: string, operation: OperationOf<K>): State {
  return handlers[kind].next(task, action_id, now, operation);
}

export function prepareUvTaskControl(task: SimulationTaskEntity, operation: UvControlOperation, input: Readonly<{
  commit_id: string; now_ms: number; correlation: Correlation & { operation_id: string };
}>): UvControlCommit {
  const value = task.value, { now_ms, correlation, commit_id } = input, action_id = value.action_ids[value.action_index];
  checkLocal(value.task_version === operation.expected_task_version, Code.VersionConflict);
  checkLocal(action_id !== undefined && value.plan.move_list[value.action_index]?.action === ActionType.Uv, Code.UnsupportedAction);
  checkLocal(value.started_at !== null && value.finished_at === null, Code.InvalidState);
  checkLocal(validLocalTime(now_ms) && Date.parse(value.updated_at) <= now_ms, Code.InvalidTime);
  const now = new Date(now_ms).toISOString(), next = uvControlState(operation.kind, value, action_id, now, operation);
  const handoff = next.status === TaskStatus.Succeeded && value.action_index + 1 < value.plan.move_list.length;
  const replacement = { ...task, version: nextUvVersion(task.version), value: {
    ...value, ...next, ...(handoff && { status: TaskStatus.Running, finished_at: null, action_index: value.action_index + 1, progress: null, progress_seq: nextUvVersion(value.progress_seq) }), task_version: nextUvVersion(value.task_version), updated_at: now,
  } };
  return immutableCopy({ event_type: JournalEventType.TaskControlCommitted, commit_id,
    correlation: { ...correlation, task_id: task.entity_id, action_id, ...(value.inflight_unit ? { unit_id: value.inflight_unit.unit_id } : {}) },
    input_event_ids: [], settlement_keys: [], changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement }],
    payload: { operation: operation.kind, phase: null, action_result: null },
  });
}
