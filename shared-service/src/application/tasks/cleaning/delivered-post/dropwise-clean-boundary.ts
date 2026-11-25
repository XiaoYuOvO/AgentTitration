import { StandaloneCleanRoute } from "../../../../../../contracts/src/simulation-snapshot.js";
import { DropwiseStage } from "../../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { cleanControlledUnit, isCleanBoundaryStage } from "../shared/index.js";
import { isManualBoundaryPause } from "../../primitives/index.js";

export function dropwiseActiveCleanBoundary(task: SimulationTaskEntity) {
  const { progress, inflight_unit } = task.value;
  if (!inflight_unit || progress?.action !== ActionType.Dropwise || progress.stage !== DropwiseStage.PostClean) return null;
  const clean = progress.clean_progress;
  return clean && cleanControlledUnit(inflight_unit, clean.stage, task.value.snapshot.actions.attached_clean_route === StandaloneCleanRoute.SyringeOnly) && clean.pending_unit_id === inflight_unit.unit_id
    && progress.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}

export function dropwisePausedCleanBoundary(task: SimulationTaskEntity): boolean {
  const { progress } = task.value;
  return progress?.action === ActionType.Dropwise && progress.stage === DropwiseStage.PostClean
    && progress.clean_progress !== null && isCleanBoundaryStage(progress.clean_progress.stage) && progress.clean_progress.pending_unit_id === null
    && isManualBoundaryPause(task, ActionType.Dropwise);
}
