import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { cleanControlledUnit, isCleanBoundaryStage } from "./clean-boundary-stages.js";
import { deviceBoundaryControl, isManualBoundaryPause } from "../core/device-boundary-task-control.js";

export function cleanActiveBoundary(task: SimulationTaskEntity) {
  const { inflight_unit, progress } = task.value;
  if (progress?.action !== ActionType.Clean || !inflight_unit || !cleanControlledUnit(inflight_unit, progress.stage)) return null;
  return progress.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}
export function cleanPausedBoundary(task: SimulationTaskEntity): boolean {
  const { progress } = task.value;
  return progress?.action === ActionType.Clean && isCleanBoundaryStage(progress.stage) && isManualBoundaryPause(task, ActionType.Clean);
}
export const standaloneCleanBoundary = Object.freeze({ action: ActionType.Clean, unit: cleanActiveBoundary, paused: cleanPausedBoundary });
export const prepareStandaloneCleanControl = deviceBoundaryControl(standaloneCleanBoundary);
