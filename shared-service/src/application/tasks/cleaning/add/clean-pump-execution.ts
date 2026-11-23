import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { IntakePumpExecutionRequest, IntakePumpIdentityRequest } from "../../primitives/index.js";
import { AddStage } from "../../../../../../contracts/src/action-progress.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";

export type CleanPumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Add>;

export function cleanPumpRequestMatches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Add>): boolean {
  const progress = task.value.progress;
  return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PreClean
    && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
    && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id;
}
