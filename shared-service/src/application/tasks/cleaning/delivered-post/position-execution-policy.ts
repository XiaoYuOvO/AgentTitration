import { isDeliveredCleanProgress } from "../../../actions/cleaning/index.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../../contracts/src/simulation-commit.js";
import {
  type PositionTransitionInput, WaterPositionErrorCode, type PositionIdentityRequest, PositionExecutionPolicy,
  WaterPositionError,
} from "../../primitives/index.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import {
  DeliveredPostCleanPositionReservation, prepareDeliveredPostCleanPositionAdvance,
} from "./delivered-post-clean-position-transition.js";
import { DeliveredPostCleanPositionQueryContext } from "./delivered-post-clean-position-query.js";
import { DropwiseIntakeError } from "../../../actions/dropwise/index.js";
import { matchesPostCleanPosition } from "../shared/index.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import {
  DeliveredPostCleanPostLiftReservation, prepareDeliveredPostCleanLiftAdvance,
} from "./delivered-post-clean-lift-after-transition.js";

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
