import { AddStage, DropwiseStage, TitrationStage } from "../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { matchesTitrationSourcePhase } from "../actions/titration-refill-source-state.js";
import { DropwiseIntakeError } from "./dropwise-intake-context.js";
import { cleanPumpRequestMatches, cleanPumpPreparationCode } from "./clean-pump-execution.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { PumpContextError, PumpContextErrorCode } from "../actions/water-pump-context.js";
import { StandaloneCleanError } from "../actions/standalone-clean-context.js";
import type { IntakePumpAction, IntakePumpIdentityRequest } from "./intake-pump-execution.js";

export abstract class IntakePumpExecutorScope<A extends IntakePumpAction> {
  abstract matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<A>): boolean;
  abstract inventoryId(task: SimulationTaskEntity): string;
  errorCode(error: unknown) { return error instanceof PumpContextError ? error.code : null; }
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
class StandaloneCleanIntakePumpScope extends IntakePumpExecutorScope<ActionType.Clean> {
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Clean>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Clean && !progress.completed && progress.stage === CleanStage.Aspirate
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.snapshot.bindings.syringe_clean; }
  override errorCode(error: unknown) { return error instanceof StandaloneCleanError ? PumpContextErrorCode.InvalidState : super.errorCode(error); }
}
class PreCleanIntakePumpScope extends IntakePumpExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Add>): boolean {
    return cleanPumpRequestMatches(task, request);
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.snapshot.bindings.syringe_clean; }
  override errorCode(error: unknown) { return cleanPumpPreparationCode(error); }
}
class PostCleanIntakePumpScope extends IntakePumpExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PostClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.Aspirate;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.snapshot.bindings.syringe_clean; }
  override errorCode(error: unknown) { return cleanPumpPreparationCode(error); }
}
class AddIntakePumpScope extends IntakePumpExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Aspirate
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.progress?.dependency_versions.sources[0]?.inventory_id ?? ""; }
}
class DropwiseIntakePumpScope extends IntakePumpExecutorScope<ActionType.Dropwise> {
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Aspirate
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.progress?.dependency_versions.sources[0]?.inventory_id ?? ""; }
}
class DropwisePostCleanIntakePumpScope extends IntakePumpExecutorScope<ActionType.Dropwise> {
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.PostClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.Aspirate;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.snapshot.bindings.syringe_clean; }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError ? PumpContextErrorCode.InvalidState : super.errorCode(error); }
}
class TitrationIntakePumpScope extends IntakePumpExecutorScope<ActionType.Titrate> {
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationSourcePhase(progress, TitrationStage.Aspirate)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.progress?.dependency_versions.sources[0]?.inventory_id ?? ""; }
}
export const titrationIntakePumpScope = Object.freeze(new TitrationIntakePumpScope());
export const dropwisePostCleanIntakePumpScope = Object.freeze(new DropwisePostCleanIntakePumpScope());
export const dropwiseIntakePumpScope = Object.freeze(new DropwiseIntakePumpScope());
export const addIntakePumpScope = Object.freeze(new AddIntakePumpScope());
export const waterIntakePumpScope = Object.freeze(new WaterIntakePumpScope());
export const postCleanIntakePumpScope = Object.freeze(new PostCleanIntakePumpScope());
export const preCleanIntakePumpScope = Object.freeze(new PreCleanIntakePumpScope());
export const standaloneCleanIntakePumpScope = Object.freeze(new StandaloneCleanIntakePumpScope());
