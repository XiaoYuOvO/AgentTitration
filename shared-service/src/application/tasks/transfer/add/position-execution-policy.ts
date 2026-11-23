import { AddSourcePositionReservation, prepareAddSourcePositionAdvance } from "./add-source-position-transition.js";
import { AddSourcePositionQueryContext } from "./add-source-position-query.js";
import {
  type PositionTransitionInput, WaterPositionErrorCode, WaterPositionError, type PositionIdentityRequest,
  PositionExecutionPolicy,
} from "../../primitives/index.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { AddStage } from "../../../../../../contracts/src/action-progress.js";
import { TransferPositionError } from "../../../actions/transfer/index.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { AddIntakeLiftReservation, prepareAddIntakeLiftAdvance } from "./add-intake-lift-transition.js";
import { TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import { AddTargetPositionReservation, prepareAddTargetPositionAdvance } from "./add-target-position-transition.js";
import { AddTargetPositionQueryContext } from "./add-target-position-query.js";
import { AddDispenseLiftReservation, prepareAddDispenseLiftAdvance } from "./add-dispense-lift-transition.js";

class AddSourcePositionPolicy extends PositionExecutionPolicy<ActionType.Add> {
  override createReservation(input: PositionTransitionInput): AddSourcePositionReservation { return AddSourcePositionReservation.create(input); }
  override readonly prepareAdvance = prepareAddSourcePositionAdvance;
  override createQuery(input: PositionTransitionInput): AddSourcePositionQueryContext { return AddSourcePositionQueryContext.create(input); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Source
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

class AddIntakeLiftPolicy extends PositionExecutionPolicy<ActionType.Add> {
  override createReservation(input: PositionTransitionInput): AddIntakeLiftReservation { return AddIntakeLiftReservation.create(input); }
  override readonly prepareAdvance = prepareAddIntakeLiftAdvance;
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Aspirate
      && progress.transfer_progress?.stage === TransferStage.PostLift && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

class AddTargetPositionPolicy extends PositionExecutionPolicy<ActionType.Add> {
  override createReservation(input: PositionTransitionInput): AddTargetPositionReservation { return AddTargetPositionReservation.create(input); }
  override readonly prepareAdvance = prepareAddTargetPositionAdvance;
  override createQuery(input: PositionTransitionInput): AddTargetPositionQueryContext { return AddTargetPositionQueryContext.create(input); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Target
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

class AddDispenseLiftPolicy extends PositionExecutionPolicy<ActionType.Add> {
  override createReservation(input: PositionTransitionInput): AddDispenseLiftReservation { return AddDispenseLiftReservation.create(input); }
  override readonly prepareAdvance = prepareAddDispenseLiftAdvance;
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Dispense
      && progress.transfer_progress?.stage === TransferStage.PostLift && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

export const addDispenseLiftPolicy = Object.freeze(new AddDispenseLiftPolicy());

export const addTargetPositionPolicy = Object.freeze(new AddTargetPositionPolicy());

export const addIntakeLiftPolicy = Object.freeze(new AddIntakeLiftPolicy());

export const addSourcePositionPolicy = Object.freeze(new AddSourcePositionPolicy());
