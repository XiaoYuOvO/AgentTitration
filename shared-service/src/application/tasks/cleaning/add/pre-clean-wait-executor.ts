import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import { CleanWaitExecutorBase, type CleanWaitRequest, type CleanWaitInput, type CleanWaitDecision } from "../shared/index.js";
import { prepareCleanWait } from "./add-clean-wait.js";

export class CleanWaitExecutor extends CleanWaitExecutorBase<ActionType.Add> {
  protected override matches(task: SimulationTaskEntity, request: CleanWaitRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id;
  }
  protected override decide(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return prepareCleanWait(input, commit_id, correlation); }
}
