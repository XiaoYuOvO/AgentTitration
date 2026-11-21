import { DropwiseDispensePumpReservation } from "../transfer/dropwise-dispense-pump-transition.js";
import { AddDispensePumpReservation } from "../transfer/add-dispense-pump-transition.js";
import type { WaterPumpInput } from "../../actions/water-pump-context.js";
import { WaterPumpReservation } from "../transfer/water-pump-transition.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { AddStage, DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { PumpAction, PumpExecutionRequest } from "./pump-execution.js";

export abstract class PumpExecutionPolicy<A extends PumpAction> {
  abstract createReservation(input: WaterPumpInput): PumpReservation;
  abstract matches(task: SimulationTaskEntity, request: PumpExecutionRequest<A>): boolean;
}
class WaterPumpPolicy extends PumpExecutionPolicy<ActionType.Water> {
  override createReservation(input: WaterPumpInput): WaterPumpReservation { return WaterPumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: PumpExecutionRequest<ActionType.Water>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
class AddDispensePumpPolicy extends PumpExecutionPolicy<ActionType.Add> {
  override createReservation(input: WaterPumpInput): AddDispensePumpReservation { return AddDispensePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: PumpExecutionRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Dispense
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
class DropwiseDispensePumpPolicy extends PumpExecutionPolicy<ActionType.Dropwise> {
  override createReservation(input: WaterPumpInput): DropwiseDispensePumpReservation { return DropwiseDispensePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: PumpExecutionRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Dispense
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
export const dropwiseDispensePumpPolicy = Object.freeze(new DropwiseDispensePumpPolicy());
export const addDispensePumpPolicy = Object.freeze(new AddDispensePumpPolicy());
export const waterPumpPolicy = Object.freeze(new WaterPumpPolicy());

export type PumpReservation = WaterPumpReservation | AddDispensePumpReservation | DropwiseDispensePumpReservation;
