import type { WaterPumpInput } from "../../../actions/water/index.js";
import { WaterPumpReservation } from "./water-pump-transition.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { type PumpExecutionRequest, PumpExecutionPolicy } from "../../primitives/index.js";

class WaterPumpPolicy extends PumpExecutionPolicy<ActionType.Water> {
  override createReservation(input: WaterPumpInput): WaterPumpReservation { return WaterPumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: PumpExecutionRequest<ActionType.Water>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}

export const waterPumpPolicy = Object.freeze(new WaterPumpPolicy());
