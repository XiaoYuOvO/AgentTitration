import { CleanPositionError } from "../../../actions/cleaning/index.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../../contracts/src/simulation-commit.js";
import {
  type PositionTransitionInput, WaterPositionErrorCode, type PositionIdentityRequest, PositionExecutionPolicy,
  WaterPositionError,
} from "../../primitives/index.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { prepareCleanPositionAdvance } from "./clean-position-advance.js";
import { CleanPositionQueryContext } from "./clean-position-query.js";
import { CleanPositionReservation } from "./clean-position-transition.js";
import { AddStage } from "../../../../../../contracts/src/action-progress.js";
import { preparePostCleanPositionAdvance } from "./post-clean-position-advance.js";
import { matchesPostCleanPosition } from "../shared/index.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { preparePostCleanLiftAdvance } from "./post-clean-lift-advance.js";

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

export const postCleanPositionPolicy = Object.freeze(new PostCleanPositionPolicy());

export const postCleanPostLiftPolicy = Object.freeze(new PostCleanPostLiftPolicy());

export const postCleanQueryPolicy = Object.freeze(new PostCleanQueryPolicy());

export const preCleanPositionPolicy = Object.freeze(new PreCleanPositionPolicy());
