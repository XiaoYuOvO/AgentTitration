import { preCleanProgress, type PreCleanAction } from "../../../actions/cleaning/index.js";
import type { IntakePumpExecutionRequest, IntakePumpIdentityRequest } from "../../primitives/index.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";

export type CleanPumpExecutionRequest = IntakePumpExecutionRequest<PreCleanAction>;

export function cleanPumpRequestMatches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<PreCleanAction>): boolean {
  const progress = preCleanProgress(task.value.progress);
  return progress !== null
    && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
    && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id;
}
