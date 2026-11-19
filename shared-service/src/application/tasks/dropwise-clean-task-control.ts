import { DropwiseStage } from "../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { deviceBoundaryControl, isManualBoundaryPause } from "./device-boundary-task-control.js";

export function dropwiseActiveCleanGroup(task: SimulationTaskEntity) {
  const { progress, inflight_unit } = task.value;
  if (inflight_unit?.kind !== ExecutionUnitKind.Parallel || progress?.action !== ActionType.Dropwise || progress.stage !== DropwiseStage.PostClean) return null;
  const clean = progress.clean_progress;
  return clean?.stage === CleanStage.ParallelDispense && clean.pending_unit_id === inflight_unit.unit_id
    && progress.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}
export function dropwisePausedCleanGroup(task: SimulationTaskEntity): boolean {
  const { progress } = task.value;
  return progress?.action === ActionType.Dropwise && progress.stage === DropwiseStage.PostClean
    && progress.clean_progress?.stage === CleanStage.LiftAfter && progress.clean_progress.pending_unit_id === null
    && isManualBoundaryPause(task, ActionType.Dropwise);
}
export const prepareDropwiseCleanControl = deviceBoundaryControl({ action: ActionType.Dropwise, unit: dropwiseActiveCleanGroup, paused: dropwisePausedCleanGroup });
