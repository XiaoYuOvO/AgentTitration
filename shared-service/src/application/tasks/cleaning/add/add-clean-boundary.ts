import { StandaloneCleanRoute } from "../../../../../../contracts/src/simulation-snapshot.js";
import { AddStage } from "../../../../../../contracts/src/action-progress.js";
import type { CleanProgress } from "../../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { cleanControlledUnit, isCleanBoundaryStage } from "../shared/index.js";
import { isManualBoundaryPause } from "../../primitives/index.js";
import { preCleanProgress } from "../../../actions/cleaning/index.js";

export function preCleanActiveBoundary(task: SimulationTaskEntity) {
  return activeCleanBoundary(task, preCleanProgress(task.value.progress)?.clean_progress);
}

export function preCleanPausedBoundary(task: SimulationTaskEntity): boolean {
  return pausedCleanBoundary(task, preCleanProgress(task.value.progress)?.clean_progress);
}

function nestedClean(task: SimulationTaskEntity) {
  const progress = task.value.progress;
  return progress?.action === ActionType.Add && (progress.stage === AddStage.PreClean || progress.stage === AddStage.PostClean) ? progress.clean_progress : null;
}

function activeCleanBoundary(task: SimulationTaskEntity, clean: CleanProgress | null | undefined) {
  const { inflight_unit, progress } = task.value;
  if (!inflight_unit || !clean || !cleanControlledUnit(inflight_unit, clean.stage, task.value.snapshot.actions.attached_clean_route === StandaloneCleanRoute.SyringeOnly)) return null;
  return clean.pending_unit_id === inflight_unit.unit_id && progress?.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}

function pausedCleanBoundary(task: SimulationTaskEntity, clean: CleanProgress | null | undefined): boolean {
  const progress = task.value.progress;
  return !!progress && !!clean && isCleanBoundaryStage(clean.stage) && clean.pending_unit_id === null && isManualBoundaryPause(task, progress.action);
}

export function addActiveCleanBoundary(task: SimulationTaskEntity) { return activeCleanBoundary(task, nestedClean(task)); }
export function addPausedCleanBoundary(task: SimulationTaskEntity) { return pausedCleanBoundary(task, nestedClean(task)); }
