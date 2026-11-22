import { AddStage, DropwiseStage } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, type TransferProgress } from "../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TransferPositionError } from "./position-motion.js";

function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }

type StateCheck = (condition: boolean) => asserts condition;

export function runningAction(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, requireState: StateCheck) {
  const value = task.value;
  requireState(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  return definition.plan.move_list[value.action_index];
}

function startedAction(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, requireState: StateCheck) {
  const action = runningAction(task, definition, requireState);
  requireState(task.value.started_at !== null && task.value.finished_at === null);
  return action;
}

export function matchesCurrentAction(task: SimulationTaskEntity, progress: { readonly action_id: string; readonly action_index: number }): boolean {
  const { action_ids, action_index } = task.value;
  return progress.action_index === action_index && progress.action_id === action_ids[action_index];
}

export function addTransferProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition,
  stage: AddStage.Source | AddStage.Aspirate | AddStage.Target | AddStage.Dispense) {
  const action = runningAction(task, definition, check), actionProgress = task.value.progress;
  check(action?.action === ActionType.Add && actionProgress?.action === ActionType.Add && !actionProgress.completed && actionProgress.stage === stage);
  check(matchesCurrentAction(task, actionProgress) && actionProgress.pending_unit_id === null && actionProgress.clean_progress === null);
  return { action, actionProgress };
}

export function dropwiseTransferProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition,
  stage: DropwiseStage.Source | DropwiseStage.Aspirate | DropwiseStage.Target | DropwiseStage.Dispense) {
  const { action, actionProgress } = runningDropwiseProgress(task, definition, check);
  check(actionProgress.stage === stage);
  return { action, actionProgress };
}

export function runningDropwiseProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, requireState: StateCheck) {
  const action = startedAction(task, definition, requireState), actionProgress = task.value.progress;
  requireState(action?.action === ActionType.Dropwise && actionProgress?.action === ActionType.Dropwise && !actionProgress.completed);
  requireState(matchesCurrentAction(task, actionProgress) && actionProgress.pending_unit_id === null && actionProgress.clean_progress === null);
  return { action, actionProgress };
}

export function runningTitrationProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, requireState: StateCheck) {
  const action = startedAction(task, definition, requireState), actionProgress = task.value.progress;
  requireState(action?.action === ActionType.Titrate && actionProgress?.action === ActionType.Titrate && !actionProgress.completed);
  requireState(matchesCurrentAction(task, actionProgress));
  return { action, actionProgress };
}

export function runningWaterProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, requireState: StateCheck) {
  const action = runningAction(task, definition, requireState), actionProgress = task.value.progress;
  requireState(action?.action === ActionType.Water && actionProgress?.action === ActionType.Water && !actionProgress.completed);
  requireState(matchesCurrentAction(task, actionProgress) && actionProgress.pending_unit_id === null);
  return { action, actionProgress };
}

export function sourceTransfer(transfer: TransferProgress | null): TransferProgress {
  check(transfer !== null && transfer.pending_unit_id === null && transfer.direction === TransferDirection.Aspirate);
  check(transfer.location.kind === TransferLocationKind.Source && transfer.location.source_id === transfer.source_id);
  return transfer;
}

export function targetTransfer(transfer: TransferProgress | null, tube: number): TransferProgress {
  check(transfer !== null && transfer.pending_unit_id === null && transfer.direction === TransferDirection.Dispense);
  check(transfer.location.kind === TransferLocationKind.Target && transfer.location.tube_id === tube);
  return transfer;
}
