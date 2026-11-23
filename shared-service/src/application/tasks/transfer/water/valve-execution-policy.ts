import { WaterValveReservation } from "./water-valve-transition.js";
import { type ValveInput, type ValveIdentityRequest, ValveExecutionPolicy } from "../../primitives/index.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";

class WaterValvePolicy extends ValveExecutionPolicy<ActionType.Water> {
  override createReservation(input: ValveInput): WaterValveReservation { return WaterValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Water>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}

export const waterValvePolicy = Object.freeze(new WaterValvePolicy());
