import { AddDispensePumpReservation } from "./add-dispense-pump-transition.js";
import type { DeviceTransitionInput } from "../../../actions/core/index.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { AddStage } from "../../../../../../contracts/src/action-progress.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { type PumpExecutionRequest, PumpExecutionPolicy } from "../../primitives/index.js";

class AddDispensePumpPolicy extends PumpExecutionPolicy<ActionType.Add> {
  override createReservation(input: DeviceTransitionInput): AddDispensePumpReservation { return AddDispensePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: PumpExecutionRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Dispense
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}

export const addDispensePumpPolicy = Object.freeze(new AddDispensePumpPolicy());
