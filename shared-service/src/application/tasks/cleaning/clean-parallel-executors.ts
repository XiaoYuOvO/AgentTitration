import { matchesAddPostCleanStage } from "./clean-boundary-stages.js";
import { isDeliveredCleanProgress, StandaloneCleanError } from "../../actions/cleaning/index.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { PumpContextErrorCode } from "../../actions/transfer/index.js";
import { DropwiseIntakeError } from "../../actions/dropwise/index.js";
import { CleanParallelPumpExecutor } from "./clean-parallel-pump-executor.js";
import type { CleanParallelPumpExecutionRequest } from "./clean-parallel-pump-executor.js";
import type { CleanParallelInput } from "./clean-parallel-support.js";
import { CleanParallelReservation } from "./clean-parallel-transition.js";
import { DeliveredPostCleanParallelReservation } from "./delivered-post-clean-parallel-transition.js";
import { StandaloneCleanParallelReservation } from "./standalone-clean-parallel-transition.js";

export type DeliveredPostCleanParallelPumpExecutionRequest = CleanParallelPumpExecutionRequest<ActionType.Dropwise | ActionType.Titrate>;
export class DeliveredPostCleanParallelPumpExecutor extends CleanParallelPumpExecutor<ActionType.Dropwise | ActionType.Titrate> {
  protected override matches(task: SimulationTaskEntity, request: DeliveredPostCleanParallelPumpExecutionRequest): boolean {
    const progress = task.value.progress;
    return isDeliveredCleanProgress(progress, request.identity)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.ParallelDispense;
  }
  protected override createReservation(input: CleanParallelInput): DeliveredPostCleanParallelReservation { return DeliveredPostCleanParallelReservation.create(input); }
  protected override preparationCode(error: unknown) { return error instanceof DropwiseIntakeError ? PumpContextErrorCode.InvalidState : super.preparationCode(error); }
}

export class PostCleanParallelPumpExecutor extends CleanParallelPumpExecutor {
  protected override matches(task: SimulationTaskEntity, request: CleanParallelPumpExecutionRequest): boolean {
    return matchesAddPostCleanStage(task, request, CleanStage.ParallelDispense);
  }
  protected override createReservation(input: CleanParallelInput): CleanParallelReservation { return CleanParallelReservation.createPost(input); }
}

export class StandaloneCleanParallelPumpExecutor extends CleanParallelPumpExecutor<ActionType.Clean> {
  protected override matches(task: SimulationTaskEntity, request: CleanParallelPumpExecutionRequest<ActionType.Clean>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Clean && !progress.completed && progress.stage === CleanStage.ParallelDispense
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id;
  }
  protected override createReservation(input: CleanParallelInput): StandaloneCleanParallelReservation { return StandaloneCleanParallelReservation.create(input); }
  protected override preparationCode(error: unknown) { return error instanceof StandaloneCleanError ? PumpContextErrorCode.InvalidState : super.preparationCode(error); }
}
