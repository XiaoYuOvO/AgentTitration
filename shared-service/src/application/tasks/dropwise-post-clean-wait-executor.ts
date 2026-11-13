import { DropwiseStage } from "../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import { CleanWaitExecutor } from "./clean-wait-executor.js";
import type { CleanWaitRequest } from "./clean-wait-executor.js";
import { prepareDropwisePostCleanWait } from "./clean-wait.js";
import type { CleanWaitInput, CleanWaitDecision } from "./clean-wait.js";
import { DropwiseIntakeError } from "./dropwise-intake-context.js";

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
