import { StandaloneCleanError, CleanPositionError, isDeliveredCleanProgress } from "../../actions/cleaning/index.js";
import { StandaloneCleanIntakeValveReservation } from "./standalone-clean-intake-valve-transition.js";
import { type ValveInput, type ValveIdentityRequest, ValveExecutionPolicy } from "../primitives/index.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { ValveContextErrorCode } from "../../actions/transfer/index.js";
import { StandaloneCleanDispenseValveReservation } from "./standalone-clean-dispense-valve-transition.js";
import { CleanValveReservation } from "./clean-valve-transition.js";
import { AddStage } from "../../../../../contracts/src/action-progress.js";
import { matchesAddPostCleanStage } from "./clean-boundary-stages.js";
import { DeliveredPostCleanIntakeValveReservation } from "./delivered-post-clean-intake-valve-transition.js";
import { DropwiseIntakeError } from "../../actions/dropwise/index.js";
import { DeliveredPostCleanDispenseValveReservation } from "./delivered-post-clean-dispense-valve-transition.js";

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
    return matchesAddPostCleanStage(task, request, CleanStage.IntakeValve);
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}

class PostCleanDispenseValvePolicy extends ValveExecutionPolicy<ActionType.Add> {
  override createReservation(input: ValveInput): CleanValveReservation { return CleanValveReservation.createPostDispense(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Add>): boolean {
    return matchesAddPostCleanStage(task, request, CleanStage.DispenseValve);
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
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

export const postCleanIntakeValvePolicy = Object.freeze(new PostCleanIntakeValvePolicy());

export const postCleanDispenseValvePolicy = Object.freeze(new PostCleanDispenseValvePolicy());

export const preCleanValvePolicy = Object.freeze(new PreCleanValvePolicy());

export const standaloneCleanIntakeValvePolicy = Object.freeze(new StandaloneCleanIntakeValvePolicy());

export const standaloneCleanDispenseValvePolicy = Object.freeze(new StandaloneCleanDispenseValvePolicy());
