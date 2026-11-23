import { AddIntakeValveReservation } from "./add-intake-valve-transition.js";
import { type ValveInput, type ValveIdentityRequest, ValveExecutionPolicy } from "../../primitives/index.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { AddStage } from "../../../../../../contracts/src/action-progress.js";
import { AddDispenseValveReservation } from "./add-dispense-valve-transition.js";

class AddIntakeValvePolicy extends ValveExecutionPolicy<ActionType.Add> {
  override createReservation(input: ValveInput): AddIntakeValveReservation { return AddIntakeValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Source
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}

class AddDispenseValvePolicy extends ValveExecutionPolicy<ActionType.Add> {
  override createReservation(input: ValveInput): AddDispenseValveReservation { return AddDispenseValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Target
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}

export const addDispenseValvePolicy = Object.freeze(new AddDispenseValvePolicy());

export const addIntakeValvePolicy = Object.freeze(new AddIntakeValvePolicy());
