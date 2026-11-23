import { StandaloneCleanError } from "../../../actions/cleaning/index.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { PumpContextErrorCode } from "../../../actions/transfer/index.js";
import { CleanParallelPumpExecutorBase, type CleanParallelPumpExecutionRequest, type CleanParallelInput } from "../shared/index.js";
import { StandaloneCleanParallelReservation } from "./standalone-clean-parallel-transition.js";

export class StandaloneCleanParallelPumpExecutor extends CleanParallelPumpExecutorBase<ActionType.Clean> {
  protected override matches(task: SimulationTaskEntity, request: CleanParallelPumpExecutionRequest<ActionType.Clean>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Clean && !progress.completed && progress.stage === CleanStage.ParallelDispense
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id;
  }
  protected override createReservation(input: CleanParallelInput): StandaloneCleanParallelReservation { return StandaloneCleanParallelReservation.create(input); }
  protected override preparationCode(error: unknown) { return error instanceof StandaloneCleanError ? PumpContextErrorCode.InvalidState : super.preparationCode(error); }
}
