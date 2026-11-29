import type { PreCleanAction } from "../../../actions/cleaning/index.js";
import { cleanPumpRequestMatches } from "./clean-pump-execution.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import { CleanWaitExecutorBase, type CleanWaitRequest, type CleanWaitInput, type CleanWaitDecision } from "../shared/index.js";
import { prepareCleanWait } from "./add-clean-wait.js";

export class CleanWaitExecutor extends CleanWaitExecutorBase<PreCleanAction> {
  protected override matches(task: SimulationTaskEntity, request: CleanWaitRequest<PreCleanAction>): boolean {
    return cleanPumpRequestMatches(task, request);
  }
  protected override decide(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return prepareCleanWait(input, commit_id, correlation); }
}
