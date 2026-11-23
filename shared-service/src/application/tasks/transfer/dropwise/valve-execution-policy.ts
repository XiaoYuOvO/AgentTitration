import { DropwiseIntakeValveReservation } from "./dropwise-intake-valve-transition.js";
import { type ValveInput, type ValveIdentityRequest, ValveExecutionPolicy } from "../../primitives/index.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { DropwiseStage } from "../../../../../../contracts/src/action-progress.js";
import { DropwiseDispenseValveReservation } from "./dropwise-dispense-valve-transition.js";

class DropwiseIntakeValvePolicy extends ValveExecutionPolicy<ActionType.Dropwise> {
  override createReservation(input: ValveInput): DropwiseIntakeValveReservation { return DropwiseIntakeValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Source
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}

export const dropwiseIntakeValvePolicy = Object.freeze(new DropwiseIntakeValvePolicy());

class DropwiseDispenseValvePolicy extends ValveExecutionPolicy<ActionType.Dropwise> {
  override createReservation(input: ValveInput): DropwiseDispenseValveReservation { return DropwiseDispenseValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Target
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}

export const dropwiseDispenseValvePolicy = Object.freeze(new DropwiseDispenseValvePolicy());
