import {
  StandaloneCleanError, CleanPositionError, type DeliveredCleanProgress, isDeliveredCleanProgress,
} from "../../actions/cleaning/index.js";
import { StandaloneCleanPositionReservation } from "./standalone-clean-position-transition.js";
import { StandaloneCleanPositionQueryContext } from "./standalone-clean-position-query.js";
import { prepareStandaloneCleanPositionAdvance } from "./standalone-clean-position-advance.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import {
  type PositionTransitionInput, WaterPositionErrorCode, WaterPositionError, type PositionIdentityRequest,
  PositionExecutionPolicy,
} from "../primitives/index.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { StandaloneCleanPostLiftReservation } from "./standalone-clean-lift-after-transition.js";
import { prepareStandaloneCleanLiftAdvance } from "./standalone-clean-lift-after-advance.js";
import { prepareCleanPositionAdvance } from "./clean-position-advance.js";
import { CleanPositionQueryContext } from "./clean-position-query.js";
import { CleanPositionReservation } from "./clean-position-transition.js";
import { AddStage } from "../../../../../contracts/src/action-progress.js";
import type { ActiveAddProgress } from "../../../domain/active-action-progress.js";
import { preparePostCleanPositionAdvance } from "./post-clean-position-advance.js";
import { preparePostCleanLiftAdvance } from "./post-clean-lift-advance.js";
import {
  DeliveredPostCleanPositionReservation, prepareDeliveredPostCleanPositionAdvance,
} from "./delivered-post-clean-position-transition.js";
import { DeliveredPostCleanPositionQueryContext } from "./delivered-post-clean-position-query.js";
import { DropwiseIntakeError } from "../../actions/dropwise/index.js";
import {
  DeliveredPostCleanPostLiftReservation, prepareDeliveredPostCleanLiftAdvance,
} from "./delivered-post-clean-lift-after-transition.js";

class StandaloneCleanPositionPolicy extends PositionExecutionPolicy<ActionType.Clean> {
  override createReservation(input: PositionTransitionInput): StandaloneCleanPositionReservation { return StandaloneCleanPositionReservation.create(input); }
  override createQuery(input: PositionTransitionInput): StandaloneCleanPositionQueryContext { return StandaloneCleanPositionQueryContext.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareStandaloneCleanPositionAdvance(input, commit_id, correlation); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Clean>): boolean {
    const value = task.value, progress = value.progress;
    if (value.task_version !== request.expected_task_version) return false;
    if (!progress) return (value.status === TaskStatus.Accepted || value.status === TaskStatus.Running)
      && value.plan.move_list[value.action_index]?.action === ActionType.Clean && value.action_ids[value.action_index] === request.identity.action_id && request.identity.action_index === value.action_index;
    return progress?.action === ActionType.Clean && !progress.completed
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id
      && (progress.stage === CleanStage.Inspect || progress.stage === CleanStage.Lift || progress.stage === CleanStage.Waste || progress.stage === CleanStage.Lower);
  }
  override errorCode(error: unknown) { return error instanceof StandaloneCleanError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

class StandaloneCleanPostLiftPolicy extends PositionExecutionPolicy<ActionType.Clean> {
  override createReservation(input: PositionTransitionInput): StandaloneCleanPostLiftReservation { return StandaloneCleanPostLiftReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareStandaloneCleanLiftAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Clean>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Clean && !progress.completed && progress.stage === CleanStage.PostLift
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof StandaloneCleanError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

class StandaloneCleanQueryPolicy extends StandaloneCleanPositionPolicy {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Clean>): boolean {
    return task.value.progress?.action === ActionType.Clean && super.matches(task, request) && task.value.progress.stage !== CleanStage.Inspect;
  }
}

class PreCleanPositionPolicy extends PositionExecutionPolicy<ActionType.Add> {
  override createReservation(input: PositionTransitionInput): CleanPositionReservation { return CleanPositionReservation.create(input); }
  override createQuery(input: PositionTransitionInput): CleanPositionQueryContext { return CleanPositionQueryContext.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareCleanPositionAdvance(input, commit_id, correlation); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PreClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

function matchesPostCleanPosition(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add | ActionType.Dropwise | ActionType.Titrate>,
  progress: ActiveAddProgress | DeliveredCleanProgress) {
  const clean = progress.clean_progress;
  return task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
    && progress.action_index === request.identity.action_index && clean !== null && clean.node_id === request.identity.node_id
    && (clean.stage === CleanStage.Inspect || clean.stage === CleanStage.Lift || clean.stage === CleanStage.Waste || clean.stage === CleanStage.Lower);
}

class PostCleanPositionPolicy extends PositionExecutionPolicy<ActionType.Add> {
  override createReservation(input: PositionTransitionInput): CleanPositionReservation { return CleanPositionReservation.createPost(input); }
  override createQuery(input: PositionTransitionInput): CleanPositionQueryContext { return CleanPositionQueryContext.createPost(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return preparePostCleanPositionAdvance(input, commit_id, correlation); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    if (progress?.action !== ActionType.Add || progress.completed || progress.stage !== AddStage.PostClean) return false;
    return matchesPostCleanPosition(task, request, progress);
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

class PostCleanPostLiftPolicy extends PositionExecutionPolicy<ActionType.Add> {
  override createReservation(input: PositionTransitionInput): CleanPositionReservation { return CleanPositionReservation.createPostLift(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return preparePostCleanLiftAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PostClean
      && progress.clean_progress?.stage === CleanStage.PostLift && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.clean_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

class PostCleanQueryPolicy extends PostCleanPositionPolicy {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return super.matches(task, request) && progress?.action === ActionType.Add && !progress.completed && progress.clean_progress?.stage !== CleanStage.Inspect;
  }
}

class DeliveredPostCleanPositionPolicy extends PositionExecutionPolicy<ActionType.Dropwise | ActionType.Titrate> {
  override createReservation(input: PositionTransitionInput): DeliveredPostCleanPositionReservation { return DeliveredPostCleanPositionReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareDeliveredPostCleanPositionAdvance(input, commit_id, correlation); }
  override createQuery(input: PositionTransitionInput): DeliveredPostCleanPositionQueryContext { return DeliveredPostCleanPositionQueryContext.create(input); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise | ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    if (!isDeliveredCleanProgress(progress, request.identity)) return false;
    return matchesPostCleanPosition(task, request, progress);
  }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

class DeliveredPostCleanPostLiftPolicy extends PositionExecutionPolicy<ActionType.Dropwise | ActionType.Titrate> {
  override createReservation(input: PositionTransitionInput): DeliveredPostCleanPostLiftReservation { return DeliveredPostCleanPostLiftReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareDeliveredPostCleanLiftAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise | ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return isDeliveredCleanProgress(progress, request.identity)
      && progress.clean_progress?.stage === CleanStage.PostLift && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.clean_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

export const deliveredPostCleanPostLiftPolicy = Object.freeze(new DeliveredPostCleanPostLiftPolicy());

class DeliveredPostCleanQueryPolicy extends DeliveredPostCleanPositionPolicy {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise | ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return super.matches(task, request) && isDeliveredCleanProgress(progress, request.identity) && progress.clean_progress?.stage !== CleanStage.Inspect;
  }
}

export const deliveredPostCleanPositionPolicy = Object.freeze(new DeliveredPostCleanPositionPolicy());

export const deliveredPostCleanQueryPolicy = Object.freeze(new DeliveredPostCleanQueryPolicy());

export const postCleanPositionPolicy = Object.freeze(new PostCleanPositionPolicy());

export const postCleanPostLiftPolicy = Object.freeze(new PostCleanPostLiftPolicy());

export const postCleanQueryPolicy = Object.freeze(new PostCleanQueryPolicy());

export const preCleanPositionPolicy = Object.freeze(new PreCleanPositionPolicy());

export const standaloneCleanPositionPolicy = Object.freeze(new StandaloneCleanPositionPolicy());

export const standaloneCleanQueryPolicy = Object.freeze(new StandaloneCleanQueryPolicy());

export const standaloneCleanPostLiftPolicy = Object.freeze(new StandaloneCleanPostLiftPolicy());
