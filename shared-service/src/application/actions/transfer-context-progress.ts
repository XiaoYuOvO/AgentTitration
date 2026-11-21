import { AddStage, DropwiseStage } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, type TransferProgress } from "../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import type { ActiveAddProgress, ActiveDropwiseProgress } from "../../domain/active-action-progress.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TransferPositionError } from "./position-motion.js";

function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }

function runningAction(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value;
  check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  return definition.plan.move_list[value.action_index];
}

function requireCurrentProgress(task: SimulationTaskEntity, progress: ActiveAddProgress | ActiveDropwiseProgress): void {
  const value = task.value;
  check(progress.action_id === value.action_ids[value.action_index] && progress.action_index === value.action_index
    && progress.pending_unit_id === null && progress.clean_progress === null);
}

export function addTransferProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition,
  stage: AddStage.Source | AddStage.Aspirate | AddStage.Target | AddStage.Dispense) {
  const action = runningAction(task, definition), actionProgress = task.value.progress;
  check(action?.action === ActionType.Add && actionProgress?.action === ActionType.Add && !actionProgress.completed && actionProgress.stage === stage);
  requireCurrentProgress(task, actionProgress);
  return { action, actionProgress };
}

export function dropwiseTransferProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition,
  stage: DropwiseStage.Source | DropwiseStage.Aspirate | DropwiseStage.Target | DropwiseStage.Dispense) {
  const action = runningAction(task, definition), { progress: actionProgress, started_at, finished_at } = task.value;
  check(started_at !== null && finished_at === null);
  check(action?.action === ActionType.Dropwise && actionProgress?.action === ActionType.Dropwise && !actionProgress.completed && actionProgress.stage === stage);
  requireCurrentProgress(task, actionProgress);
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
