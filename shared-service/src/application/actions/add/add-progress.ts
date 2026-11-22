import { AddStage } from "../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { runningAction, matchesCurrentAction, TransferPositionError } from "../transfer/index.js";

function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }

export function addTransferProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition,
  stage: AddStage.Source | AddStage.Aspirate | AddStage.Target | AddStage.Dispense) {
  const action = runningAction(task, definition, check), actionProgress = task.value.progress;
  check(action?.action === ActionType.Add && actionProgress?.action === ActionType.Add && !actionProgress.completed && actionProgress.stage === stage);
  check(matchesCurrentAction(task, actionProgress) && actionProgress.pending_unit_id === null && actionProgress.clean_progress === null);
  return { action, actionProgress };
}
