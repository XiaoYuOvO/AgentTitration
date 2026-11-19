import { AddStage } from "../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { deviceBoundaryControl, isManualBoundaryPause } from "./device-boundary-task-control.js";

function nestedClean(task: SimulationTaskEntity) {
  const progress = task.value.progress;
  return progress?.action === ActionType.Add && (progress.stage === AddStage.PreClean || progress.stage === AddStage.PostClean) ? progress.clean_progress : null;
}
export function addActiveCleanGroup(task: SimulationTaskEntity) {
  const { inflight_unit, progress } = task.value, clean = nestedClean(task);
  if (inflight_unit?.kind !== ExecutionUnitKind.Parallel || clean?.stage !== CleanStage.ParallelDispense) return null;
  return clean.pending_unit_id === inflight_unit.unit_id && progress?.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}
export function addPausedCleanGroup(task: SimulationTaskEntity): boolean {
  const clean = nestedClean(task);
  return clean?.stage === CleanStage.LiftAfter && clean.pending_unit_id === null && isManualBoundaryPause(task, ActionType.Add);
}
export const prepareAddCleanControl = deviceBoundaryControl({ action: ActionType.Add, unit: addActiveCleanGroup, paused: addPausedCleanGroup });
