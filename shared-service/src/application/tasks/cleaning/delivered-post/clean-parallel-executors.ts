import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { type CleanParallelPumpExecutionRequest, CleanParallelPumpExecutorBase, type CleanParallelInput } from "../shared/index.js";
import { isDeliveredCleanProgress } from "../../../actions/cleaning/index.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { PumpContextErrorCode } from "../../../actions/transfer/index.js";
import { DropwiseIntakeError } from "../../../actions/dropwise/index.js";
import { DeliveredPostCleanParallelReservation } from "./delivered-post-clean-parallel-transition.js";

export type DeliveredPostCleanParallelPumpExecutionRequest = CleanParallelPumpExecutionRequest<ActionType.Dropwise | ActionType.Titrate>;

export class DeliveredPostCleanParallelPumpExecutor extends CleanParallelPumpExecutorBase<ActionType.Dropwise | ActionType.Titrate> {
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
