import { AddStage } from "../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { CleanParallelPumpExecutor } from "./clean-parallel-pump-executor.js";
import type { CleanParallelPumpExecutionRequest } from "./clean-parallel-pump-executor.js";
import { CleanParallelReservation } from "./clean-parallel-transition.js";
import type { CleanParallelInput } from "./clean-parallel-support.js";

export class PostCleanParallelPumpExecutor extends CleanParallelPumpExecutor {
  protected override matches(task: SimulationTaskEntity, request: CleanParallelPumpExecutionRequest): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PostClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.ParallelDispense;
  }
  protected override createReservation(input: CleanParallelInput): CleanParallelReservation { return CleanParallelReservation.createPost(input); }
}
