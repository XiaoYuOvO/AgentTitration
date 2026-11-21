import { isDeliveredCleanProgress } from "../../actions/delivered-clean-progress.js";
import { AddIntakeValveReservation } from "../transfer/add-intake-valve-transition.js";
import { DeliveredPostCleanDispenseValveReservation } from "../cleaning/delivered-post-clean-dispense-valve-transition.js";
import { DeliveredPostCleanIntakeValveReservation } from "../cleaning/delivered-post-clean-intake-valve-transition.js";
import { DropwiseIntakeValveReservation } from "../transfer/dropwise-intake-valve-transition.js";
import { TitrationDispenseValveReservation } from "../titration/titration-dispense-valve-transition.js";
import { TitrationIntakeValveReservation } from "../titration/titration-intake-valve-transition.js";
import { DropwiseDispenseValveReservation } from "../transfer/dropwise-dispense-valve-transition.js";
import { AddDispenseValveReservation } from "../transfer/add-dispense-valve-transition.js";
import { CleanValveReservation } from "../cleaning/clean-valve-transition.js";
import { WaterValveReservation } from "../transfer/water-valve-transition.js";
import { StandaloneCleanIntakeValveReservation } from "../cleaning/standalone-clean-intake-valve-transition.js";
import { StandaloneCleanDispenseValveReservation } from "../cleaning/standalone-clean-dispense-valve-transition.js";
import type { ValveInput } from "./valve-transition-support.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { matchesTitrationSourcePhase } from "../../actions/titration-refill-source-state.js";
import { matchesTitrationTargetPhase } from "../../actions/titration-refill-target-state.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { AddStage, DropwiseStage, TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { CleanPositionError } from "../../actions/pre-clean-context.js";
import { StandaloneCleanError } from "../../actions/standalone-clean-context.js";
import { DropwiseIntakeError } from "../transfer/dropwise-intake-context.js";
import { ValveContextError, ValveContextErrorCode } from "../../actions/valve-context-support.js";
import type { ValveAction, ValveIdentityRequest } from "./valve-execution.js";

export abstract class ValveExecutionPolicy<A extends ValveAction> {
  abstract createReservation(input: ValveInput): ValveReservation;
  abstract matches(task: SimulationTaskEntity, request: ValveIdentityRequest<A>): boolean;
  errorCode(error: unknown) { return error instanceof ValveContextError ? error.code : null; }
}
class WaterValvePolicy extends ValveExecutionPolicy<ActionType.Water> {
  override createReservation(input: ValveInput): WaterValveReservation { return WaterValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Water>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
class StandaloneCleanIntakeValvePolicy extends ValveExecutionPolicy<ActionType.Clean> {
  override createReservation(input: ValveInput): StandaloneCleanIntakeValveReservation { return StandaloneCleanIntakeValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Clean>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Clean && !progress.completed && progress.stage === CleanStage.IntakeValve
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof StandaloneCleanError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}
class StandaloneCleanDispenseValvePolicy extends ValveExecutionPolicy<ActionType.Clean> {
  override createReservation(input: ValveInput): StandaloneCleanDispenseValveReservation { return StandaloneCleanDispenseValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Clean>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Clean && !progress.completed && progress.stage === CleanStage.DispenseValve
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) {
    return error instanceof StandaloneCleanError || error instanceof CleanPositionError ? ValveContextErrorCode.InvalidState : super.errorCode(error);
  }
}
class PreCleanValvePolicy extends ValveExecutionPolicy<ActionType.Add> {
  override createReservation(input: ValveInput): CleanValveReservation { return CleanValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PreClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}
class PostCleanIntakeValvePolicy extends ValveExecutionPolicy<ActionType.Add> {
  override createReservation(input: ValveInput): CleanValveReservation { return CleanValveReservation.createPost(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PostClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.IntakeValve;
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}
class PostCleanDispenseValvePolicy extends ValveExecutionPolicy<ActionType.Add> {
  override createReservation(input: ValveInput): CleanValveReservation { return CleanValveReservation.createPostDispense(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PostClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.DispenseValve;
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}
class AddIntakeValvePolicy extends ValveExecutionPolicy<ActionType.Add> {
  override createReservation(input: ValveInput): AddIntakeValveReservation { return AddIntakeValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Source
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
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
class DeliveredPostCleanIntakeValvePolicy extends ValveExecutionPolicy<ActionType.Dropwise | ActionType.Titrate> {
  override createReservation(input: ValveInput): DeliveredPostCleanIntakeValveReservation { return DeliveredPostCleanIntakeValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Dropwise | ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return isDeliveredCleanProgress(progress, request.identity)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.IntakeValve;
  }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}
class DeliveredPostCleanDispenseValvePolicy extends ValveExecutionPolicy<ActionType.Dropwise | ActionType.Titrate> {
  override createReservation(input: ValveInput): DeliveredPostCleanDispenseValveReservation { return DeliveredPostCleanDispenseValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Dropwise | ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return isDeliveredCleanProgress(progress, request.identity)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.DispenseValve;
  }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError || error instanceof CleanPositionError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}
export const deliveredPostCleanDispenseValvePolicy = Object.freeze(new DeliveredPostCleanDispenseValvePolicy());
export const deliveredPostCleanIntakeValvePolicy = Object.freeze(new DeliveredPostCleanIntakeValvePolicy());
export const dropwiseDispenseValvePolicy = Object.freeze(new DropwiseDispenseValvePolicy());
class AddDispenseValvePolicy extends ValveExecutionPolicy<ActionType.Add> {
  override createReservation(input: ValveInput): AddDispenseValveReservation { return AddDispenseValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Target
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
class TitrationIntakeValvePolicy extends ValveExecutionPolicy<ActionType.Titrate> {
  override createReservation(input: ValveInput): TitrationIntakeValveReservation { return TitrationIntakeValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationSourcePhase(progress, TitrationStage.Source)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
}
export const titrationIntakeValvePolicy = Object.freeze(new TitrationIntakeValvePolicy());
class TitrationDispenseValvePolicy extends ValveExecutionPolicy<ActionType.Titrate> {
  override createReservation(input: ValveInput): TitrationDispenseValveReservation { return TitrationDispenseValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationTargetPhase(progress)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
}
export const titrationDispenseValvePolicy = Object.freeze(new TitrationDispenseValvePolicy());
export const addDispenseValvePolicy = Object.freeze(new AddDispenseValvePolicy());
export const addIntakeValvePolicy = Object.freeze(new AddIntakeValvePolicy());
export const waterValvePolicy = Object.freeze(new WaterValvePolicy());
export const postCleanIntakeValvePolicy = Object.freeze(new PostCleanIntakeValvePolicy());
export const postCleanDispenseValvePolicy = Object.freeze(new PostCleanDispenseValvePolicy());
export const preCleanValvePolicy = Object.freeze(new PreCleanValvePolicy());
export const standaloneCleanIntakeValvePolicy = Object.freeze(new StandaloneCleanIntakeValvePolicy());
export const standaloneCleanDispenseValvePolicy = Object.freeze(new StandaloneCleanDispenseValvePolicy());

export type ValveReservation = TitrationDispenseValveReservation | TitrationIntakeValveReservation | DeliveredPostCleanDispenseValveReservation | DeliveredPostCleanIntakeValveReservation | DropwiseDispenseValveReservation | DropwiseIntakeValveReservation | WaterValveReservation | CleanValveReservation | AddIntakeValveReservation | AddDispenseValveReservation | StandaloneCleanIntakeValveReservation | StandaloneCleanDispenseValveReservation;
