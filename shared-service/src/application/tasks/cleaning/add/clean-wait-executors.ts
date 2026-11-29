import type { Correlation } from "../../../../../../contracts/src/journal.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { preparePostCleanWait } from "./add-clean-wait.js";
import { CleanWaitExecutorBase, type CleanWaitDecision, type CleanWaitInput, type CleanWaitRequest } from "../shared/index.js";
import { matchesAddPostCleanStage } from "./add-clean-stage-match.js";

export class PostCleanWaitExecutor extends CleanWaitExecutorBase<ActionType.Add> {
  protected override matches(task: SimulationTaskEntity, request: CleanWaitRequest<ActionType.Add>): boolean {
    return matchesAddPostCleanStage(task, request, CleanStage.Settle);
  }
  protected override decide(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return preparePostCleanWait(input, commit_id, correlation); }
}
