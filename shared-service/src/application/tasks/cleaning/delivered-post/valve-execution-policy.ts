import { isDeliveredCleanProgress, CleanPositionError } from "../../../actions/cleaning/index.js";
import { type ValveInput, type ValveIdentityRequest, ValveExecutionPolicy } from "../../primitives/index.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { ValveContextErrorCode } from "../../../actions/transfer/index.js";
import { DeliveredPostCleanIntakeValveReservation } from "./delivered-post-clean-intake-valve-transition.js";
import { DropwiseIntakeError } from "../../../actions/dropwise/index.js";
import { DeliveredPostCleanDispenseValveReservation } from "./delivered-post-clean-dispense-valve-transition.js";

class DeliveredPostCleanIntakeValvePolicy extends ValveExecutionPolicy<ActionType.Dropwise | ActionType.Titrate> {
  override createReservation(input: ValveInput): DeliveredPostCleanIntakeValveReservation { return DeliveredPostCleanIntakeValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Dropwise | ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return isDeliveredCleanProgress(progress, request.identity)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.IntakeValve;
  }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}

class DeliveredPostCleanDispenseValvePolicy extends ValveExecutionPolicy<ActionType.Dropwise | ActionType.Titrate> {
  override createReservation(input: ValveInput): DeliveredPostCleanDispenseValveReservation { return DeliveredPostCleanDispenseValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Dropwise | ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return isDeliveredCleanProgress(progress, request.identity)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.DispenseValve;
  }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError || error instanceof CleanPositionError ? ValveContextErrorCode.InvalidState : super.errorCode(error); }
}

export const deliveredPostCleanDispenseValvePolicy = Object.freeze(new DeliveredPostCleanDispenseValvePolicy());

export const deliveredPostCleanIntakeValvePolicy = Object.freeze(new DeliveredPostCleanIntakeValvePolicy());
