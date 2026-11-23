import { WaterPositionQueryContext } from "./water-position-query.js";
import { prepareWaterPositionAdvance } from "./water-position-advance.js";
import { type PositionTransitionInput, type PositionIdentityRequest, PositionExecutionPolicy } from "../../primitives/index.js";
import { WaterPositionReservation } from "./water-position-transition.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";

class WaterPositionPolicy extends PositionExecutionPolicy<ActionType.Water> {
  override createReservation(input: PositionTransitionInput): WaterPositionReservation { return WaterPositionReservation.create(input); }
  override createQuery(input: PositionTransitionInput): WaterPositionQueryContext { return WaterPositionQueryContext.create(input); }
  override readonly prepareAdvance = prepareWaterPositionAdvance;
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Water>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}

export const waterPositionPolicy = Object.freeze(new WaterPositionPolicy());
