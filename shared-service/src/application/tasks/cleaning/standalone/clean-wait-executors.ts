import { StandaloneCleanError } from "../../../actions/cleaning/index.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { CleanWaitExecutorBase, type CleanWaitRequest, type CleanWaitDecision, type CleanWaitInput } from "../shared/index.js";
import { prepareStandaloneCleanWait } from "./standalone-clean-wait.js";

export class StandaloneCleanWaitExecutor extends CleanWaitExecutorBase<ActionType.Clean> {
  protected override matches(task: SimulationTaskEntity, request: CleanWaitRequest<ActionType.Clean>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Clean && !progress.completed && progress.stage === CleanStage.Settle
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id;
  }
  protected override preparationRejected(error: unknown): boolean { return error instanceof StandaloneCleanError || super.preparationRejected(error); }
  protected override decide(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return prepareStandaloneCleanWait(input, commit_id, correlation); }
}
