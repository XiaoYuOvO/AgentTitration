import { StandaloneCleanRoute } from "../../../../../../contracts/src/simulation-snapshot.js";
import { AddStage } from "../../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { cleanControlledUnit, isCleanBoundaryStage } from "../shared/index.js";
import { isManualBoundaryPause } from "../../primitives/index.js";

function nestedClean(task: SimulationTaskEntity) {
  const progress = task.value.progress;
  return progress?.action === ActionType.Add && (progress.stage === AddStage.PreClean || progress.stage === AddStage.PostClean) ? progress.clean_progress : null;
}

export function addActiveCleanBoundary(task: SimulationTaskEntity) {
  const { inflight_unit, progress } = task.value, clean = nestedClean(task);
  if (!inflight_unit || !clean || !cleanControlledUnit(inflight_unit, clean.stage, task.value.snapshot.actions.attached_clean_route === StandaloneCleanRoute.SyringeOnly)) return null;
  return clean.pending_unit_id === inflight_unit.unit_id && progress?.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}

export function addPausedCleanBoundary(task: SimulationTaskEntity): boolean {
  const clean = nestedClean(task);
  return clean !== null && isCleanBoundaryStage(clean.stage) && clean.pending_unit_id === null && isManualBoundaryPause(task, ActionType.Add);
}
