import type { PreCleanAction } from "../../../actions/cleaning/index.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { CleanParallelPumpExecutorBase, type CleanParallelPumpExecutionRequest, type CleanParallelInput } from "../shared/index.js";
import { cleanPumpRequestMatches } from "./clean-pump-execution.js";
import { CleanParallelReservation } from "./clean-parallel-transition.js";

export class CleanParallelPumpExecutor extends CleanParallelPumpExecutorBase<PreCleanAction> {
  protected override matches(task: SimulationTaskEntity, request: CleanParallelPumpExecutionRequest<PreCleanAction>): boolean { return cleanPumpRequestMatches(task, request); }
  protected override createReservation(input: CleanParallelInput): CleanParallelReservation { return CleanParallelReservation.create(input); }
}
