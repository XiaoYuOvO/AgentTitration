import { StandaloneCleanError, CleanPositionError } from "../../../actions/cleaning/index.js";
import { StandaloneCleanIntakeValveReservation } from "./standalone-clean-intake-valve-transition.js";
import { type ValveInput, type ValveIdentityRequest, ValveExecutionPolicy } from "../../primitives/index.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { ValveContextErrorCode } from "../../../actions/transfer/index.js";
import { StandaloneCleanDispenseValveReservation } from "./standalone-clean-dispense-valve-transition.js";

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

export const standaloneCleanIntakeValvePolicy = Object.freeze(new StandaloneCleanIntakeValvePolicy());

export const standaloneCleanDispenseValvePolicy = Object.freeze(new StandaloneCleanDispenseValvePolicy());
