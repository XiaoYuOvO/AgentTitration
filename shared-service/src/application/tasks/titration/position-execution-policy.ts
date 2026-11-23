import { TitrationSourcePositionReservation, prepareTitrationSourcePositionAdvance } from "./titration-source-position-transition.js";
import { TitrationSourcePositionQueryContext } from "./titration-source-position-query.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import {
  type PositionTransitionInput, WaterPositionErrorCode, WaterPositionError, type PositionIdentityRequest,
  PositionExecutionPolicy,
} from "../primitives/index.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { TransferPositionError } from "../../actions/transfer/index.js";
import { matchesTitrationSourcePhase, matchesTitrationTargetPhase } from "../../actions/titration/index.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { TitrationIntakeLiftReservation } from "./titration-intake-lift-transition.js";
import { prepareTitrationIntakeLiftAdvance } from "./titration-intake-lift-advance.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { TitrationTargetPositionReservation, prepareTitrationTargetPositionAdvance } from "./titration-target-position-transition.js";
import { TitrationTargetPositionQueryContext } from "./titration-target-position-query.js";
import { TitrationEndpointLiftReservation, prepareTitrationEndpointLiftAdvance } from "./titration-endpoint-lift.js";

class TitrationSourcePositionPolicy extends PositionExecutionPolicy<ActionType.Titrate> {
  override createReservation(input: PositionTransitionInput): TitrationSourcePositionReservation { return TitrationSourcePositionReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareTitrationSourcePositionAdvance(input, commit_id, correlation); }
  override createQuery(input: PositionTransitionInput): TitrationSourcePositionQueryContext { return TitrationSourcePositionQueryContext.create(input); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationSourcePhase(progress, TitrationStage.Source)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

export const titrationSourcePositionPolicy = Object.freeze(new TitrationSourcePositionPolicy());

function matchesTitrationLiftRequest(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Titrate>,
  progress: ActiveTitrationProgress, node_id: string): boolean {
  const { identity } = request;
  return task.value.task_version === request.expected_task_version && progress.action_id === identity.action_id
    && progress.action_index === identity.action_index && node_id === identity.node_id && progress.vision_session_id === identity.vision_session_id;
}

class TitrationIntakeLiftPolicy extends PositionExecutionPolicy<ActionType.Titrate> {
  override createReservation(input: PositionTransitionInput): TitrationIntakeLiftReservation { return TitrationIntakeLiftReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareTitrationIntakeLiftAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationSourcePhase(progress, TitrationStage.Aspirate)
      && progress.transfer_progress?.stage === TransferStage.PostLift && matchesTitrationLiftRequest(task, request, progress, progress.transfer_progress.node_id);
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

export const titrationIntakeLiftPolicy = Object.freeze(new TitrationIntakeLiftPolicy());

class TitrationTargetPositionPolicy extends PositionExecutionPolicy<ActionType.Titrate> {
  override createReservation(input: PositionTransitionInput): TitrationTargetPositionReservation { return TitrationTargetPositionReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareTitrationTargetPositionAdvance(input, commit_id, correlation); }
  override createQuery(input: PositionTransitionInput): TitrationTargetPositionQueryContext { return TitrationTargetPositionQueryContext.create(input); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationTargetPhase(progress)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

export const titrationTargetPositionPolicy = Object.freeze(new TitrationTargetPositionPolicy());

class TitrationEndpointLiftPolicy extends PositionExecutionPolicy<ActionType.Titrate> {
  override createReservation(input: PositionTransitionInput): TitrationEndpointLiftReservation { return TitrationEndpointLiftReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareTitrationEndpointLiftAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && progress.stage === TitrationStage.PostClean
      && progress.transfer_progress?.stage === TransferStage.Done && matchesTitrationLiftRequest(task, request, progress, progress.node_id);
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

export const titrationEndpointLiftPolicy = Object.freeze(new TitrationEndpointLiftPolicy());
