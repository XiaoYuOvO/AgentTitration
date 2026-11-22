import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { runningAction, matchesCurrentAction, type StateCheck } from "../transfer/index.js";

export function runningWaterProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, requireState: StateCheck) {
  const action = runningAction(task, definition, requireState), actionProgress = task.value.progress;
  requireState(action?.action === ActionType.Water && actionProgress?.action === ActionType.Water && !actionProgress.completed);
  requireState(matchesCurrentAction(task, actionProgress) && actionProgress.pending_unit_id === null);
  return { action, actionProgress };
}
