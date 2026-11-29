import { matchesPublishedEntity } from "../../../../domain/published-entity.js";
import { WaterStage } from "../../../../../../contracts/src/action-progress.js";
import type { WaterProgress } from "../../../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../../../../contracts/src/action-subprogress.js";
import { ClientPurpose } from "../../../../../../contracts/src/common.js";
import { DeviceResource, NativeOperation } from "../../../../../../contracts/src/device.js";
import type { NativeCommandDescription } from "../../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../../contracts/src/execution-unit.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../../../contracts/src/task-commit.js";
import type { TaskBusinessDraft } from "../../../../../../contracts/src/task-commit.js";
import type { LocalTaskOperation } from "../../../../../../contracts/src/task-runtime-schema.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../../../../contracts/src/task-state.js";
import type { TaskPause } from "../../../../../../contracts/src/task-state.js";
import type { TaskControlOperation } from "../../../../../../contracts/src/task-control.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { checkLocal, LocalTaskTransitionErrorCode as Code, validLocalTime } from "../../actions/index.js";
import { nextPumpVersion as next } from "../../primitives/index.js";
import { preCleanActiveBoundary, preCleanPausedBoundary } from "../../cleaning/index.js";

type Control = Extract<TaskBusinessDraft, { event_type: JournalEventType.TaskControlCommitted }>;
function waterVerticalMotion(stage: WaterProgress["stage"], transfer: TransferStage): boolean {
  if (stage === WaterStage.Source) return transfer === TransferStage.Lift;
  if (stage === WaterStage.Target) return transfer === TransferStage.Lift || transfer === TransferStage.Lower;
  return stage === WaterStage.Dispense && transfer === TransferStage.PostLift;
}
export function waterControlUnit(task: SimulationTaskEntity) {
  const { progress, inflight_unit: unit } = task.value;
  if (progress?.action !== ActionType.Water) return null;
  if (progress.stage === WaterStage.PreClean) return preCleanActiveBoundary(task);
  if (unit?.kind !== ExecutionUnitKind.Device) return null;
  const transfer = progress.transfer_progress;
  if (!transfer || progress.pending_unit_id !== unit.unit_id || transfer.pending_unit_id !== unit.unit_id) return null;
  return matchesWaterBoundaryCommand(unit.command, progress.stage, transfer.stage) ? unit : null;
}
function matchesWaterBoundaryCommand(command: NativeCommandDescription, stage: WaterProgress["stage"], transfer: TransferStage): boolean {
  if (command.operation === NativeOperation.MoveXy) return stage === WaterStage.Target && transfer === TransferStage.Move;
  if (command.operation === NativeOperation.MoveZ) return waterVerticalMotion(stage, transfer);
  if (command.operation === NativeOperation.Valve) return transfer === TransferStage.Valve && (stage === WaterStage.Source || stage === WaterStage.Target);
  return command.operation === NativeOperation.PumpMove && command.params.pump === DeviceResource.Syringe
    && transfer === TransferStage.Pump && (stage === WaterStage.Aspirate || stage === WaterStage.Dispense);
}
export function settledWaterBoundaryPause(task: SimulationTaskEntity): boolean {
  const { progress, pause, inflight_unit, status, cancel_intent } = task.value;
  if (status !== TaskStatus.Paused || inflight_unit !== null || cancel_intent || progress?.action !== ActionType.Water
    || progress.pending_unit_id !== null || pause?.reason !== PauseReason.ManualPause || pause.locked || pause.action_id !== progress.action_id) return false;
  if (progress.stage === WaterStage.PreClean) return preCleanPausedBoundary(task);
  const transfer = progress.transfer_progress;
  if (!transfer || transfer.pending_unit_id !== null) return false;
  return resumeWaterPhase(progress.stage, transfer);
}
function resumeWaterPhase(stage: WaterProgress["stage"], transfer: TransferProgress): boolean {
  if (stage === WaterStage.Source) return transfer.stage === TransferStage.Valve;
  if (stage === WaterStage.Target) return transfer.stage === TransferStage.Move || transfer.stage === TransferStage.Lower || transfer.stage === TransferStage.Valve;
  if (transfer.stage === TransferStage.Pump) return transfer.confirmed_steps === "0" && (stage === WaterStage.Aspirate || stage === WaterStage.Dispense);
  if (stage === WaterStage.Aspirate) return transfer.stage === TransferStage.Done;
  return stage === WaterStage.Dispense && (transfer.stage === TransferStage.PostLift || transfer.stage === TransferStage.Done)
    && transfer.confirmed_steps === transfer.selected_steps;
}
function cancelling(task: SimulationTaskEntity, now: string): SimulationTaskEntity {
  return { ...task, version: next(task.version), value: { ...task.value, status: TaskStatus.Cancelling,
    task_version: next(task.value.task_version), cancel_intent: true, updated_at: now } };
}
export function waterIntakeCancellationMatches(reserved: SimulationTaskEntity, current: SimulationTaskEntity): boolean {
  const now = Date.parse(current.value.updated_at);
  return current.value.status === TaskStatus.Cancelling && validLocalTime(now) && now >= Date.parse(reserved.value.updated_at)
    && matchesPublishedEntity(current, cancelling(reserved, current.value.updated_at));
}
type ControlOperation = Extract<LocalTaskOperation, { kind: TaskControlOperation }>;
type Operation<K extends TaskControlOperation> = Extract<ControlOperation, { kind: K }>;
function pausing(task: SimulationTaskEntity, now: string, pause_id: string, action_id: string): SimulationTaskEntity {
  const pause: TaskPause = { pause_id, action_id, reason: PauseReason.ManualPause, locked: false,
    allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel], required_items: [], reconciliation_id: null };
  return { ...task, version: next(task.version), value: { ...task.value, status: TaskStatus.Pausing, pause,
    task_version: next(task.value.task_version), updated_at: now } };
}
export function waterIntakePauseMatches(reserved: SimulationTaskEntity, current: SimulationTaskEntity): boolean {
  const { pause, status, updated_at } = current.value;
  const action_id = reserved.value.action_ids[reserved.value.action_index], now = Date.parse(updated_at);
  return status === TaskStatus.Pausing && pause !== null && action_id !== undefined
    && validLocalTime(now) && now >= Date.parse(reserved.value.updated_at)
    && matchesPublishedEntity(current, pausing(reserved, updated_at, pause.pause_id, action_id));
}
function runningIntake(task: SimulationTaskEntity): boolean {
  return waterControlUnit(task) !== null && task.value.status === TaskStatus.Running && !task.value.cancel_intent && task.value.pause === null;
}
function settlePauseControl(task: SimulationTaskEntity, now: string, status: TaskStatus.Running | TaskStatus.Cancelled): SimulationTaskEntity {
  const cancelled = status === TaskStatus.Cancelled;
  return { ...task, version: next(task.version), value: { ...task.value, status, pause: null, cancel_intent: cancelled,
    finished_at: cancelled ? now : null, task_version: next(task.value.task_version), updated_at: now } };
}
abstract class WaterIntakeControl<K extends TaskControlOperation> {
  abstract apply(task: SimulationTaskEntity, now: string, action_id: string, operation: Operation<K>): SimulationTaskEntity;
}
class PauseIntake extends WaterIntakeControl<TaskCommitOperation.Pause> {
  override apply(task: SimulationTaskEntity, now: string, action_id: string, operation: Operation<TaskCommitOperation.Pause>) {
    checkLocal(runningIntake(task), Code.InvalidState);
    return pausing(task, now, operation.pause_id, action_id);
  }
}
class ResumeIntake extends WaterIntakeControl<TaskCommitOperation.Resume> {
  override apply(task: SimulationTaskEntity, now: string) {
    checkLocal(settledWaterBoundaryPause(task) && task.value.pause?.allowed_operations.some(operation => operation === TaskAllowedOperation.Resume) === true, Code.InvalidState);
    return settlePauseControl(task, now, TaskStatus.Running);
  }
}
class CancelIntake extends WaterIntakeControl<TaskCommitOperation.Cancel> {
  override apply(task: SimulationTaskEntity, now: string) {
    if (settledWaterBoundaryPause(task) && task.value.pause?.allowed_operations.includes(TaskAllowedOperation.Cancel)) {
      return settlePauseControl(task, now, TaskStatus.Cancelled);
    }
    checkLocal(runningIntake(task), Code.InvalidState);
    return cancelling(task, now);
  }
}
const handlers: { readonly [K in TaskControlOperation]: WaterIntakeControl<K> } = Object.freeze({
  [TaskCommitOperation.Pause]: new PauseIntake(), [TaskCommitOperation.Resume]: new ResumeIntake(), [TaskCommitOperation.Cancel]: new CancelIntake(),
});
function dispatch<K extends TaskControlOperation>(kind: K, task: SimulationTaskEntity, now: string, action_id: string, operation: Operation<K>) {
  return handlers[kind].apply(task, now, action_id, operation);
}
export function prepareWaterBoundaryControl(task: SimulationTaskEntity, operation: ControlOperation, identity: Readonly<{
  correlation: Correlation & { operation_id: string }; commit_id: string; now_ms: number;
}>): Control {
  const { correlation, commit_id, now_ms } = identity, { value } = task, { kind } = operation;
  checkLocal(value.task_version === operation.expected_task_version, Code.VersionConflict);
  const unit = waterControlUnit(task), action_id = value.action_ids[value.action_index];
  checkLocal(action_id !== undefined && value.started_at !== null && value.finished_at === null, Code.InvalidState);
  const { purpose, session_id, request_id, operation_id } = correlation;
  checkLocal((purpose === ClientPurpose.Management || purpose === ClientPurpose.Mcp) && session_id !== undefined && request_id !== undefined, Code.InvalidOperation);
  checkLocal(validLocalTime(now_ms) && now_ms >= Date.parse(value.updated_at), Code.InvalidTime);
  const replacement = dispatch(kind, task, new Date(now_ms).toISOString(), action_id, operation);
  return immutableCopy({ event_type: JournalEventType.TaskControlCommitted, commit_id,
    correlation: { purpose, session_id, request_id, operation_id, action_id, task_id: task.entity_id, ...(unit ? { unit_id: unit.unit_id } : {}) },
    payload: { operation: kind, phase: null, action_result: null }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version, replacement }],
  });
}
