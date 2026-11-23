import { CleanPositionError } from "../../../actions/cleaning/index.js";
import { type ValveInput, type ValveIdentityRequest, ValveExecutionPolicy } from "../../primitives/index.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { ValveContextErrorCode } from "../../../actions/transfer/index.js";
import { CleanValveReservation } from "./clean-valve-transition.js";
import { AddStage } from "../../../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { matchesAddPostCleanStage } from "./add-clean-stage-match.js";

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

export const postCleanIntakeValvePolicy = Object.freeze(new PostCleanIntakeValvePolicy());

export const postCleanDispenseValvePolicy = Object.freeze(new PostCleanDispenseValvePolicy());

export const preCleanValvePolicy = Object.freeze(new PreCleanValvePolicy());
