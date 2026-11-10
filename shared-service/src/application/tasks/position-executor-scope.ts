import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { PositionAction, PositionIdentityRequest } from "./position-execution.js";
import { WaterPositionError } from "./position-transition-support.js";

export abstract class PositionExecutorScope<A extends PositionAction> {
  abstract matches(task: SimulationTaskEntity, request: PositionIdentityRequest<A>): boolean;
  errorCode(error: unknown) { return error instanceof WaterPositionError ? error.code : null; }
}
class WaterPositionScope extends PositionExecutorScope<ActionType.Water> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Water>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
export const waterPositionScope = Object.freeze(new WaterPositionScope());
