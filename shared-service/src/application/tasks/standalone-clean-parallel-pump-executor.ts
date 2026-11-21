import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { StandaloneCleanError } from "../actions/standalone-clean-context.js";
import { PumpContextErrorCode } from "../actions/water-pump-context.js";
import { CleanParallelPumpExecutor } from "./clean-parallel-pump-executor.js";
import type { CleanParallelPumpExecutionRequest } from "./clean-parallel-pump-executor.js";
import { StandaloneCleanParallelReservation } from "./standalone-clean-parallel-transition.js";
import type { CleanParallelInput } from "./clean-parallel-support.js";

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
