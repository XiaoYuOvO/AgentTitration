import { matchesAddPostCleanStage } from "./add-clean-stage-match.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { CleanParallelPumpExecutor } from "./pre-clean-parallel-pump-executor.js";
import type { CleanParallelPumpExecutionRequest, CleanParallelInput } from "../shared/index.js";
import { CleanParallelReservation } from "./clean-parallel-transition.js";

export class PostCleanParallelPumpExecutor extends CleanParallelPumpExecutor {
  protected override matches(task: SimulationTaskEntity, request: CleanParallelPumpExecutionRequest): boolean {
    return matchesAddPostCleanStage(task, request, CleanStage.ParallelDispense);
  }
  protected override createReservation(input: CleanParallelInput): CleanParallelReservation { return CleanParallelReservation.createPost(input); }
}
