import { CleanPositionError, type PreCleanAction } from "../../../actions/cleaning/index.js";
import { type ValveInput, type ValveIdentityRequest, ValveExecutionPolicy } from "../../primitives/index.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { ValveContextErrorCode } from "../../../actions/transfer/index.js";
import { CleanValveReservation } from "./clean-valve-transition.js";
import { cleanPumpRequestMatches } from "./clean-pump-execution.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { matchesAddPostCleanStage } from "./add-clean-stage-match.js";

class PreCleanValvePolicy extends ValveExecutionPolicy<PreCleanAction> {
  override createReservation(input: ValveInput): CleanValveReservation { return CleanValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<PreCleanAction>): boolean {
    return cleanPumpRequestMatches(task, request);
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
