import { isDeliveredCleanProgress } from "../../../actions/cleaning/index.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { PumpContextErrorCode } from "../../../actions/transfer/index.js";
import { type IntakePumpIdentityRequest, IntakePumpExecutionPolicy, type IntakePumpInput } from "../../primitives/index.js";
import { DeliveredPostCleanIntakePumpReservation } from "./delivered-post-clean-intake-pump-transition.js";
import { DropwiseIntakeError } from "../../../actions/dropwise/index.js";

class DeliveredPostCleanIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Dropwise | ActionType.Titrate> {
  override createReservation(input: IntakePumpInput): DeliveredPostCleanIntakePumpReservation { return DeliveredPostCleanIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Dropwise | ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return isDeliveredCleanProgress(progress, request.identity)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id
      && progress.clean_progress?.stage === CleanStage.Aspirate;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.snapshot.bindings.syringe_clean; }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError ? PumpContextErrorCode.InvalidState : super.errorCode(error); }
}

export const deliveredPostCleanIntakePumpPolicy = Object.freeze(new DeliveredPostCleanIntakePumpPolicy());
