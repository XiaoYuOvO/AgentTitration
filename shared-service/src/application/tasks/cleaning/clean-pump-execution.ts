import { AddStage } from "../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { CleanPositionError } from "../../actions/pre-clean-context.js";
import { PumpContextError, PumpContextErrorCode } from "../../actions/water-pump-context.js";
import type { IntakePumpExecutionRequest, IntakePumpIdentityRequest } from "../primitives/intake-pump-execution.js";

export type CleanPumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Add>;
export function cleanPumpRequestMatches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Add>): boolean {
  const progress = task.value.progress;
  return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PreClean
    && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
    && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id;
}
export function cleanPumpPreparationCode(error: unknown) {
  if (error instanceof CleanPositionError) return PumpContextErrorCode.InvalidState;
  return error instanceof PumpContextError ? error.code : null;
}
