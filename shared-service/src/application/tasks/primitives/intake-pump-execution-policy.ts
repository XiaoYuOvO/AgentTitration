import { isDeliveredCleanProgress } from "../../actions/delivered-clean-progress.js";
import { AddIntakePumpReservation } from "../transfer/add-intake-pump-transition.js";
import { DeliveredPostCleanIntakePumpReservation } from "../cleaning/delivered-post-clean-intake-pump-transition.js";
import { DropwiseIntakePumpReservation } from "../transfer/dropwise-intake-pump-transition.js";
import { TitrationIntakePumpReservation } from "../titration/titration-intake-pump-transition.js";
import type { ActionContext } from "../../actions/action-command.js";
import { CleanIntakePumpReservation } from "../cleaning/clean-intake-pump-transition.js";
import { WaterIntakePumpReservation } from "../transfer/water-intake-pump-transition.js";
import { StandaloneCleanIntakePumpReservation } from "../cleaning/standalone-clean-intake-pump-transition.js";
import { AddStage, DropwiseStage, TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { matchesTitrationSourcePhase } from "../../actions/titration-refill-source-state.js";
import { DropwiseIntakeError } from "../transfer/dropwise-intake-context.js";
import { cleanPumpRequestMatches, cleanPumpPreparationCode } from "../cleaning/clean-pump-execution.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { PumpContextError, PumpContextErrorCode } from "../../actions/water-pump-context.js";
import { StandaloneCleanError } from "../../actions/standalone-clean-context.js";
import type { IntakePumpAction, IntakePumpIdentityRequest } from "./intake-pump-execution.js";

export abstract class IntakePumpExecutionPolicy<A extends IntakePumpAction> {
  abstract createReservation(input: IntakePumpInput): IntakePumpReservation;
  abstract matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<A>): boolean;
  abstract inventoryId(task: SimulationTaskEntity): string;
  errorCode(error: unknown) { return error instanceof PumpContextError ? error.code : null; }
}
class WaterIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Water> {
  override createReservation(input: IntakePumpInput): WaterIntakePumpReservation { return WaterIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Water>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.snapshot.bindings.valve_water; }
}
class StandaloneCleanIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Clean> {
  override createReservation(input: IntakePumpInput): StandaloneCleanIntakePumpReservation { return StandaloneCleanIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Clean>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Clean && !progress.completed && progress.stage === CleanStage.Aspirate
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.snapshot.bindings.syringe_clean; }
  override errorCode(error: unknown) { return error instanceof StandaloneCleanError ? PumpContextErrorCode.InvalidState : super.errorCode(error); }
}
class PreCleanIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Add> {
  override createReservation(input: IntakePumpInput): CleanIntakePumpReservation { return CleanIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Add>): boolean {
    return cleanPumpRequestMatches(task, request);
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.snapshot.bindings.syringe_clean; }
  override errorCode(error: unknown) { return cleanPumpPreparationCode(error); }
}
class PostCleanIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Add> {
  override createReservation(input: IntakePumpInput): CleanIntakePumpReservation { return CleanIntakePumpReservation.createPost(input); }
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
class AddIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Add> {
  override createReservation(input: IntakePumpInput): AddIntakePumpReservation { return AddIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Aspirate
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.progress?.dependency_versions.sources[0]?.inventory_id ?? ""; }
}
class DropwiseIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Dropwise> {
  override createReservation(input: IntakePumpInput): DropwiseIntakePumpReservation { return DropwiseIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Aspirate
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.progress?.dependency_versions.sources[0]?.inventory_id ?? ""; }
}
class DeliveredPostCleanIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Dropwise | ActionType.Titrate> {
  override createReservation(input: IntakePumpInput): DeliveredPostCleanIntakePumpReservation { return DeliveredPostCleanIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Dropwise | ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return isDeliveredCleanProgress(progress, request.identity)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.Aspirate;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.snapshot.bindings.syringe_clean; }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError ? PumpContextErrorCode.InvalidState : super.errorCode(error); }
}
class TitrationIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Titrate> {
  override createReservation(input: IntakePumpInput): TitrationIntakePumpReservation { return TitrationIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationSourcePhase(progress, TitrationStage.Aspirate)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.progress?.dependency_versions.sources[0]?.inventory_id ?? ""; }
}
export const titrationIntakePumpPolicy = Object.freeze(new TitrationIntakePumpPolicy());
export const deliveredPostCleanIntakePumpPolicy = Object.freeze(new DeliveredPostCleanIntakePumpPolicy());
export const dropwiseIntakePumpPolicy = Object.freeze(new DropwiseIntakePumpPolicy());
export const addIntakePumpPolicy = Object.freeze(new AddIntakePumpPolicy());
export const waterIntakePumpPolicy = Object.freeze(new WaterIntakePumpPolicy());
export const postCleanIntakePumpPolicy = Object.freeze(new PostCleanIntakePumpPolicy());
export const preCleanIntakePumpPolicy = Object.freeze(new PreCleanIntakePumpPolicy());
export const standaloneCleanIntakePumpPolicy = Object.freeze(new StandaloneCleanIntakePumpPolicy());

export type IntakePumpReservation = TitrationIntakePumpReservation | DeliveredPostCleanIntakePumpReservation | DropwiseIntakePumpReservation | WaterIntakePumpReservation | CleanIntakePumpReservation | AddIntakePumpReservation | StandaloneCleanIntakePumpReservation;

export type IntakePumpInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }> }>;
