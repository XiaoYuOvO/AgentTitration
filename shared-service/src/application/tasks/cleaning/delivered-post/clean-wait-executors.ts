import { isDeliveredCleanProgress } from "../../../actions/cleaning/index.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { DropwiseIntakeError } from "../../../actions/dropwise/index.js";
import { CleanWaitExecutorBase, type CleanWaitRequest, type CleanWaitDecision, type CleanWaitInput } from "../shared/index.js";
import { prepareDeliveredPostCleanWait } from "./delivered-post-clean-wait.js";

export class DeliveredPostCleanWaitExecutor extends CleanWaitExecutorBase<ActionType.Dropwise | ActionType.Titrate> {
  protected override matches(task: SimulationTaskEntity, request: CleanWaitRequest<ActionType.Dropwise | ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return isDeliveredCleanProgress(progress, request.identity)
      && progress.clean_progress?.stage === CleanStage.Settle && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index && progress.clean_progress.node_id === request.identity.node_id;
  }
  protected override preparationRejected(error: unknown): boolean { return error instanceof DropwiseIntakeError || super.preparationRejected(error); }
  protected override decide(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return prepareDeliveredPostCleanWait(input, commit_id, correlation); }
}
