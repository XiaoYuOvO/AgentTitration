import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { PauseReason, TaskRequirementKind, TaskStatus } from "../../../../../contracts/src/task-state.js";

export function pendingTitrationReadiness({ value }: SimulationTaskEntity) {
  const actionProgress = value.progress;
  if (actionProgress?.action !== ActionType.Titrate || actionProgress.completed || actionProgress.transfer_progress !== null
    || (actionProgress.stage !== TitrationStage.Source && actionProgress.stage !== TitrationStage.Target)) return null;
  if (actionProgress.pending_unit_id !== null || value.inflight_unit !== null || value.cancel_intent || actionProgress.dose_epoch !== null
    || actionProgress.action_index !== value.action_index || actionProgress.action_id !== value.action_ids[value.action_index]) return null;
  return actionProgress;
}

export function pausedForTitrationReadiness(task: SimulationTaskEntity): boolean {
  const { status, pause } = task.value, actionProgress = pendingTitrationReadiness(task);
  return actionProgress !== null && status === TaskStatus.Paused && pause !== null && !pause.locked && pause.action_id === actionProgress.action_id
    && (pause.reason === PauseReason.VisionUnavailable || pause.reason === PauseReason.VisionTimeout)
    && pause.required_items.some(item => item.kind === TaskRequirementKind.VisionReady && item.vision_session_id === actionProgress.vision_session_id);
}
