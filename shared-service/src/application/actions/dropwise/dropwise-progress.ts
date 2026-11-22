import { DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { startedAction, matchesCurrentAction, type StateCheck, TransferPositionError } from "../transfer/index.js";

function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }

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
