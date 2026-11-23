import { DropwiseSourcePositionReservation, prepareDropwiseSourcePositionAdvance } from "./dropwise-source-position-transition.js";
import { DropwiseSourcePositionQueryContext } from "./dropwise-source-position-query.js";
import {
  type PositionTransitionInput, WaterPositionErrorCode, WaterPositionError, type PositionIdentityRequest,
  PositionExecutionPolicy,
} from "../../primitives/index.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { DropwiseStage } from "../../../../../../contracts/src/action-progress.js";
import { TransferPositionError } from "../../../actions/transfer/index.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { DropwiseTargetPositionReservation, prepareDropwiseTargetPositionAdvance } from "./dropwise-target-position-transition.js";
import { DropwiseTargetPositionQueryContext } from "./dropwise-target-position-query.js";
import { DropwiseIntakeLiftReservation, prepareDropwiseIntakeLiftAdvance } from "./dropwise-intake-lift-transition.js";
import { TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import { DropwiseDispenseLiftReservation, prepareDropwiseDispenseLiftAdvance } from "./dropwise-dispense-lift-transition.js";

class DropwiseSourcePositionPolicy extends PositionExecutionPolicy<ActionType.Dropwise> {
  override createReservation(input: PositionTransitionInput): DropwiseSourcePositionReservation { return DropwiseSourcePositionReservation.create(input); }
  override readonly prepareAdvance = prepareDropwiseSourcePositionAdvance;
  override createQuery(input: PositionTransitionInput): DropwiseSourcePositionQueryContext { return DropwiseSourcePositionQueryContext.create(input); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Source
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

export const dropwiseSourcePositionPolicy = Object.freeze(new DropwiseSourcePositionPolicy());

class DropwiseTargetPositionPolicy extends PositionExecutionPolicy<ActionType.Dropwise> {
  override createReservation(input: PositionTransitionInput): DropwiseTargetPositionReservation { return DropwiseTargetPositionReservation.create(input); }
  override readonly prepareAdvance = prepareDropwiseTargetPositionAdvance;
  override createQuery(input: PositionTransitionInput): DropwiseTargetPositionQueryContext { return DropwiseTargetPositionQueryContext.create(input); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Target
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

export const dropwiseTargetPositionPolicy = Object.freeze(new DropwiseTargetPositionPolicy());

class DropwiseIntakeLiftPolicy extends PositionExecutionPolicy<ActionType.Dropwise> {
  override createReservation(input: PositionTransitionInput): DropwiseIntakeLiftReservation { return DropwiseIntakeLiftReservation.create(input); }
  override readonly prepareAdvance = prepareDropwiseIntakeLiftAdvance;
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Aspirate
      && progress.transfer_progress?.stage === TransferStage.PostLift && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

export const dropwiseIntakeLiftPolicy = Object.freeze(new DropwiseIntakeLiftPolicy());

class DropwiseDispenseLiftPolicy extends PositionExecutionPolicy<ActionType.Dropwise> {
  override createReservation(input: PositionTransitionInput): DropwiseDispenseLiftReservation { return DropwiseDispenseLiftReservation.create(input); }
  override readonly prepareAdvance = prepareDropwiseDispenseLiftAdvance;
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Dispense
      && progress.transfer_progress?.stage === TransferStage.PostLift && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

export const dropwiseDispenseLiftPolicy = Object.freeze(new DropwiseDispenseLiftPolicy());
