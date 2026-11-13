import { ActionType } from "../../../../contracts/src/plan.js";
import { AddStage, DropwiseStage } from "../../../../contracts/src/action-progress.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { PumpAction, PumpExecutionRequest } from "./pump-execution.js";

export abstract class PumpExecutorScope<A extends PumpAction> {
  abstract matches(task: SimulationTaskEntity, request: PumpExecutionRequest<A>): boolean;
}
class WaterPumpScope extends PumpExecutorScope<ActionType.Water> {
  override matches(task: SimulationTaskEntity, request: PumpExecutionRequest<ActionType.Water>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
class AddDispensePumpScope extends PumpExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: PumpExecutionRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Dispense
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
class DropwiseDispensePumpScope extends PumpExecutorScope<ActionType.Dropwise> {
  override matches(task: SimulationTaskEntity, request: PumpExecutionRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Dispense
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
export const dropwiseDispensePumpScope = Object.freeze(new DropwiseDispensePumpScope());
export const addDispensePumpScope = Object.freeze(new AddDispensePumpScope());
export const waterPumpScope = Object.freeze(new WaterPumpScope());
