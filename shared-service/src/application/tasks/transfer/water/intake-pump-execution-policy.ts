import { waterSourceId } from "../../../../domain/water-route.js";
import { WaterIntakePumpReservation } from "./water-intake-pump-transition.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { type IntakePumpIdentityRequest, IntakePumpExecutionPolicy, type IntakePumpInput } from "../../primitives/index.js";

class WaterIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Water> {
  override createReservation(input: IntakePumpInput): WaterIntakePumpReservation { return WaterIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Water>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return waterSourceId(task.value.snapshot); }
}

export const waterIntakePumpPolicy = Object.freeze(new WaterIntakePumpPolicy());
