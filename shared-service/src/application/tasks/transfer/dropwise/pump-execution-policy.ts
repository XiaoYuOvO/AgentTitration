import { DropwiseDispensePumpReservation } from "./dropwise-dispense-pump-transition.js";
import type { DeviceTransitionInput } from "../../../actions/core/index.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { DropwiseStage } from "../../../../../../contracts/src/action-progress.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { type PumpExecutionRequest, PumpExecutionPolicy } from "../../primitives/index.js";

class DropwiseDispensePumpPolicy extends PumpExecutionPolicy<ActionType.Dropwise> {
  override createReservation(input: DeviceTransitionInput): DropwiseDispensePumpReservation { return DropwiseDispensePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: PumpExecutionRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Dispense
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}

export const dropwiseDispensePumpPolicy = Object.freeze(new DropwiseDispensePumpPolicy());
