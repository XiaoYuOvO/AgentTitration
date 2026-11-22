import { PauseReason, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { activeDrugTransferBoundary, pausedDrugTransferBoundary } from "../core/drug-position-control.js";
import { cleanControlledUnit, isCleanBoundaryStage } from "../cleaning/clean-boundary-stages.js";
import { deviceBoundaryControl, isManualBoundaryPause } from "../core/device-boundary-task-control.js";

export function dropwiseActiveCleanBoundary(task: SimulationTaskEntity) {
  const { progress, inflight_unit } = task.value;
  if (!inflight_unit || progress?.action !== ActionType.Dropwise || progress.stage !== DropwiseStage.PostClean) return null;
  const clean = progress.clean_progress;
  return clean && cleanControlledUnit(inflight_unit, clean.stage) && clean.pending_unit_id === inflight_unit.unit_id
    && progress.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}
export function dropwisePausedCleanBoundary(task: SimulationTaskEntity): boolean {
  const { progress } = task.value;
  return progress?.action === ActionType.Dropwise && progress.stage === DropwiseStage.PostClean
    && progress.clean_progress !== null && isCleanBoundaryStage(progress.clean_progress.stage) && progress.clean_progress.pending_unit_id === null
    && isManualBoundaryPause(task, ActionType.Dropwise);
}
export function dropwiseActiveBoundary(task: SimulationTaskEntity) {
  return dropwiseActiveCleanBoundary(task) ?? activeDrugTransferBoundary(task, ActionType.Dropwise);
}

export function dropwiseResiduePause(task: SimulationTaskEntity): boolean {
  const { status, progress, pause, inflight_unit } = task.value;
  return status === TaskStatus.Paused && pause?.reason === PauseReason.ResidueRemaining && !pause.locked
    && progress?.action === ActionType.Dropwise && !progress.completed && pause.action_id === progress.action_id
    && progress.stage === DropwiseStage.PostClean && progress.clean_progress?.stage === CleanStage.Inspect && inflight_unit === null;
}
export function dropwisePausedBoundary(task: SimulationTaskEntity): boolean {
  return dropwisePausedCleanBoundary(task) || dropwiseResiduePause(task) || pausedDrugTransferBoundary(task, ActionType.Dropwise);
}

export const dropwiseBoundary = Object.freeze({ action: ActionType.Dropwise, unit: dropwiseActiveBoundary, paused: dropwisePausedBoundary });
export const prepareDropwiseBoundaryControl = deviceBoundaryControl(dropwiseBoundary);
