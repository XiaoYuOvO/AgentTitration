import { ActionType } from "../../../../contracts/src/plan.js";
import { matchesTitrationSourcePhase } from "../actions/titration-refill-source-state.js";
import { matchesTitrationTargetPhase } from "../actions/titration-refill-target-state.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { AddStage, DropwiseStage, TitrationStage } from "../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { CleanPositionError } from "../actions/pre-clean-context.js";
import { StandaloneCleanError } from "../actions/standalone-clean-context.js";
import { DropwiseIntakeError } from "./dropwise-intake-context.js";
import { ValveContextError, ValveContextErrorCode } from "../actions/valve-context-support.js";
import type { ValveAction, ValveIdentityRequest } from "./valve-execution.js";

export abstract class ValveExecutorScope<A extends ValveAction> {
  abstract matches(task: SimulationTaskEntity, request: ValveIdentityRequest<A>): boolean;
  errorCode(error: unknown) { return error instanceof ValveContextError ? error.code : null; }
}
class WaterValveScope extends ValveExecutorScope<ActionType.Water> {
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Water>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
class StandaloneCleanIntakeValveScope extends ValveExecutorScope<ActionType.Clean> {
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Clean>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Clean && !progress.completed && progress.stage === CleanStage.IntakeValve
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof StandaloneCleanError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}
class StandaloneCleanDispenseValveScope extends ValveExecutorScope<ActionType.Clean> {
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
class PreCleanValveScope extends ValveExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PreClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}
class PostCleanIntakeValveScope extends ValveExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PostClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.IntakeValve;
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}
class PostCleanDispenseValveScope extends ValveExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PostClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.DispenseValve;
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}
class AddIntakeValveScope extends ValveExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Source
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
class DropwiseIntakeValveScope extends ValveExecutorScope<ActionType.Dropwise> {
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Source
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
export const dropwiseIntakeValveScope = Object.freeze(new DropwiseIntakeValveScope());
class DropwiseDispenseValveScope extends ValveExecutorScope<ActionType.Dropwise> {
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Target
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
class DropwisePostCleanIntakeValveScope extends ValveExecutorScope<ActionType.Dropwise> {
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.PostClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.IntakeValve;
  }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}
class DropwisePostCleanDispenseValveScope extends ValveExecutorScope<ActionType.Dropwise> {
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.PostClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.DispenseValve;
  }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError || error instanceof CleanPositionError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}
export const dropwisePostCleanDispenseValveScope = Object.freeze(new DropwisePostCleanDispenseValveScope());
export const dropwisePostCleanIntakeValveScope = Object.freeze(new DropwisePostCleanIntakeValveScope());
export const dropwiseDispenseValveScope = Object.freeze(new DropwiseDispenseValveScope());
class AddDispenseValveScope extends ValveExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Target
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
class TitrationIntakeValveScope extends ValveExecutorScope<ActionType.Titrate> {
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationSourcePhase(progress, TitrationStage.Source)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
}
export const titrationIntakeValveScope = Object.freeze(new TitrationIntakeValveScope());
class TitrationDispenseValveScope extends ValveExecutorScope<ActionType.Titrate> {
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationTargetPhase(progress)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
}
export const titrationDispenseValveScope = Object.freeze(new TitrationDispenseValveScope());
export const addDispenseValveScope = Object.freeze(new AddDispenseValveScope());
export const addIntakeValveScope = Object.freeze(new AddIntakeValveScope());
export const waterValveScope = Object.freeze(new WaterValveScope());
export const postCleanIntakeValveScope = Object.freeze(new PostCleanIntakeValveScope());
export const postCleanDispenseValveScope = Object.freeze(new PostCleanDispenseValveScope());
export const preCleanValveScope = Object.freeze(new PreCleanValveScope());
export const standaloneCleanIntakeValveScope = Object.freeze(new StandaloneCleanIntakeValveScope());
export const standaloneCleanDispenseValveScope = Object.freeze(new StandaloneCleanDispenseValveScope());
