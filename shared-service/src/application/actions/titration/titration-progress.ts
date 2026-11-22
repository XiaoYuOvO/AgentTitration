import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { startedAction, matchesCurrentAction, type StateCheck } from "../transfer/index.js";

export function runningTitrationProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, requireState: StateCheck) {
  const action = startedAction(task, definition, requireState), actionProgress = task.value.progress;
  requireState(action?.action === ActionType.Titrate && actionProgress?.action === ActionType.Titrate && !actionProgress.completed);
  requireState(matchesCurrentAction(task, actionProgress));
  return { action, actionProgress };
}
