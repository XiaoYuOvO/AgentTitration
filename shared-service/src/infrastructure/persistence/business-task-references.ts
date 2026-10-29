import type { ActionProgress } from "../../../../contracts/src/action-progress.js";
import type { ActionResult } from "../../../../contracts/src/action-decision.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";

type Task = SimulationTaskEntity["value"];

function taskIdentityMatches(entity: SimulationTaskEntity, task_id: string | undefined): boolean {
  const task = entity.value;
  return entity.entity_id === task.task_id && task_id === entity.entity_id
    && task.action_ids.length === task.plan.move_list.length && task.action_index < task.action_ids.length;
}
function progressMatches(task: Task, progress: ActionProgress): boolean {
  return task.action_ids[progress.action_index] === progress.action_id
    && task.plan.move_list[progress.action_index]?.action === progress.action;
}
function currentReferencesMatch(task: Task): boolean {
  if (task.progress !== null && (!progressMatches(task, task.progress) || task.progress.action_index !== task.action_index)) return false;
  return task.pause === null || task.pause.action_id === task.action_ids[task.action_index];
}
function inflightReferencesMatch(task: Task): boolean {
  const unit = task.inflight_unit;
  return unit === null || (progressMatches(task, unit.next_progress)
    && unit.next_progress.action_index === task.action_index && unit.plan_revision === task.plan_revision);
}
function resultReferencesMatch(task: Task, result: ActionResult | null): boolean {
  return result === null || progressMatches(task, result.progress);
}
function budgetReferencesMatch(task: Task): boolean {
  const budgets = new Set<string>();
  const calibrations = Object.values(task.snapshot.calibrations);
  for (const budget of task.budgets) {
    if (task.action_ids[budget.action_index] !== budget.action_id || budgets.has(budget.action_id)
      || !calibrations.some((calibration) => calibration.calibration_id === budget.calibration_id
        && calibration.version === budget.calibration_version)) return false;
    budgets.add(budget.action_id);
  }
  return true;
}
export function taskReferencesMatch(entity: SimulationTaskEntity, task_id: string | undefined, result: ActionResult | null): boolean {
  const task = entity.value;
  return taskIdentityMatches(entity, task_id) && currentReferencesMatch(task) && inflightReferencesMatch(task)
    && resultReferencesMatch(task, result) && budgetReferencesMatch(task);
}
