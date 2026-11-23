import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { activeDrugTransferBoundary, pausedDrugTransferBoundary } from "../../core/index.js";
import { addActiveCleanBoundary, addPausedCleanBoundary } from "../../cleaning/index.js";
import { deviceBoundaryControl } from "../../primitives/index.js";

export function addActiveBoundary(task: SimulationTaskEntity) {
  return addActiveCleanBoundary(task) ?? activeDrugTransferBoundary(task, ActionType.Add);
}

export function addPausedBoundary(task: SimulationTaskEntity): boolean {
  return addPausedCleanBoundary(task) || pausedDrugTransferBoundary(task, ActionType.Add);
}

export const addBoundary = Object.freeze({ action: ActionType.Add, unit: addActiveBoundary, paused: addPausedBoundary });

export const prepareAddBoundaryControl = deviceBoundaryControl(addBoundary);
