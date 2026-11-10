import { ActionType } from "../../../../contracts/src/plan.js";
import { AddStage } from "../../../../contracts/src/action-progress.js";
import { CleanPositionError } from "../actions/pre-clean-context.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { WaterPumpError, WaterPumpErrorCode } from "../actions/water-pump-context.js";
import type { IntakePumpAction, IntakePumpIdentityRequest } from "./intake-pump-execution.js";

export abstract class IntakePumpExecutorScope<A extends IntakePumpAction> {
  abstract matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<A>): boolean;
  abstract inventoryId(task: SimulationTaskEntity): string;
  errorCode(error: unknown) { return error instanceof WaterPumpError ? error.code : null; }
}
class WaterIntakePumpScope extends IntakePumpExecutorScope<ActionType.Water> {
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Water>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.snapshot.bindings.valve_water; }
}
class PreCleanIntakePumpScope extends IntakePumpExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PreClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.snapshot.bindings.syringe_clean; }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? WaterPumpErrorCode.InvalidState : super.errorCode(error); }
}
export const waterIntakePumpScope = Object.freeze(new WaterIntakePumpScope());
export const preCleanIntakePumpScope = Object.freeze(new PreCleanIntakePumpScope());
