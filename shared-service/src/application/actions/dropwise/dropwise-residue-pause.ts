import { PauseReason, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";

export function dropwiseResiduePause(task: SimulationTaskEntity): boolean {
  const { status, progress, pause, inflight_unit } = task.value;
  return status === TaskStatus.Paused && pause?.reason === PauseReason.ResidueRemaining && !pause.locked
    && progress?.action === ActionType.Dropwise && !progress.completed && pause.action_id === progress.action_id
    && progress.stage === DropwiseStage.PostClean && progress.clean_progress?.stage === CleanStage.Inspect && inflight_unit === null;
}
