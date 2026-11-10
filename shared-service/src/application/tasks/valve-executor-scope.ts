import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { WaterValveError } from "../actions/valve-context-support.js";
import type { ValveAction, ValveIdentityRequest } from "./valve-execution.js";

export abstract class ValveExecutorScope<A extends ValveAction> {
  abstract matches(task: SimulationTaskEntity, request: ValveIdentityRequest<A>): boolean;
  errorCode(error: unknown) { return error instanceof WaterValveError ? error.code : null; }
}
class WaterValveScope extends ValveExecutorScope<ActionType.Water> {
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Water>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
export const waterValveScope = Object.freeze(new WaterValveScope());
