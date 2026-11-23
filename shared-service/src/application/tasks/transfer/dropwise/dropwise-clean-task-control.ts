import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { activeDrugTransferBoundary, pausedDrugTransferBoundary } from "../../core/index.js";
import { dropwiseActiveCleanBoundary, dropwisePausedCleanBoundary } from "../../cleaning/index.js";
import { dropwiseResiduePause } from "../../../actions/dropwise/index.js";
import { deviceBoundaryControl } from "../../primitives/index.js";

export function dropwiseActiveBoundary(task: SimulationTaskEntity) {
  return dropwiseActiveCleanBoundary(task) ?? activeDrugTransferBoundary(task, ActionType.Dropwise);
}

export function dropwisePausedBoundary(task: SimulationTaskEntity): boolean {
  return dropwisePausedCleanBoundary(task) || dropwiseResiduePause(task) || pausedDrugTransferBoundary(task, ActionType.Dropwise);
}

export const dropwiseBoundary = Object.freeze({ action: ActionType.Dropwise, unit: dropwiseActiveBoundary, paused: dropwisePausedBoundary });

export const prepareDropwiseBoundaryControl = deviceBoundaryControl(dropwiseBoundary);
