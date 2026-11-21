import { DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { StandaloneCleanError } from "../../actions/standalone-clean-context.js";
import { DropwiseIntakeError } from "../transfer/dropwise-intake-context.js";
import { CleanWaitExecutor } from "./clean-wait-executor.js";
import type { CleanWaitRequest } from "./clean-wait-executor.js";
import { prepareDropwisePostCleanWait, preparePostCleanWait } from "./clean-wait.js";
import type { CleanWaitDecision, CleanWaitInput } from "./clean-wait.js";
import { prepareStandaloneCleanWait } from "./standalone-clean-wait.js";

export class DropwisePostCleanWaitExecutor extends CleanWaitExecutor<ActionType.Dropwise> {
  protected override matches(task: SimulationTaskEntity, request: CleanWaitRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.PostClean
      && progress.clean_progress?.stage === CleanStage.Settle && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index && progress.clean_progress.node_id === request.identity.node_id;
  }
  protected override preparationRejected(error: unknown): boolean { return error instanceof DropwiseIntakeError || super.preparationRejected(error); }
  protected override decide(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return prepareDropwisePostCleanWait(input, commit_id, correlation); }
}

export class PostCleanWaitExecutor extends CleanWaitExecutor {
  protected override decide(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return preparePostCleanWait(input, commit_id, correlation); }
}

export class StandaloneCleanWaitExecutor extends CleanWaitExecutor<ActionType.Clean> {
  protected override matches(task: SimulationTaskEntity, request: CleanWaitRequest<ActionType.Clean>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Clean && !progress.completed && progress.stage === CleanStage.Settle
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id;
  }
  protected override preparationRejected(error: unknown): boolean { return error instanceof StandaloneCleanError || super.preparationRejected(error); }
  protected override decide(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return prepareStandaloneCleanWait(input, commit_id, correlation); }
}
