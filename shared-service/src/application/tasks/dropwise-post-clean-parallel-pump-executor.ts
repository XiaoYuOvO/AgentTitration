import { DropwiseStage } from "../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { DropwiseIntakeError } from "./dropwise-intake-context.js";
import { CleanParallelPumpExecutor } from "./clean-parallel-pump-executor.js";
import type { CleanParallelPumpExecutionRequest } from "./clean-parallel-pump-executor.js";
import { DropwisePostCleanParallelReservation } from "./dropwise-post-clean-parallel-transition.js";
import type { CleanParallelInput } from "./clean-parallel-support.js";
import { PumpContextErrorCode } from "../actions/water-pump-context.js";

export type DropwisePostCleanParallelPumpExecutionRequest = CleanParallelPumpExecutionRequest<ActionType.Dropwise>;
export class DropwisePostCleanParallelPumpExecutor extends CleanParallelPumpExecutor<ActionType.Dropwise> {
  protected override matches(task: SimulationTaskEntity, request: DropwisePostCleanParallelPumpExecutionRequest): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.PostClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.ParallelDispense;
  }
  protected override createReservation(input: CleanParallelInput): DropwisePostCleanParallelReservation { return DropwisePostCleanParallelReservation.create(input); }
  protected override preparationCode(error: unknown) { return error instanceof DropwiseIntakeError ? PumpContextErrorCode.InvalidState : super.preparationCode(error); }
}
