import { StandaloneCleanError } from "../../../actions/cleaning/index.js";
import { StandaloneCleanIntakePumpReservation } from "./standalone-clean-intake-pump-transition.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { PumpContextErrorCode } from "../../../actions/transfer/index.js";
import { type IntakePumpIdentityRequest, IntakePumpExecutionPolicy, type IntakePumpInput } from "../../primitives/index.js";

class StandaloneCleanIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Clean> {
  override createReservation(input: IntakePumpInput): StandaloneCleanIntakePumpReservation { return StandaloneCleanIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Clean>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Clean && !progress.completed && progress.stage === CleanStage.Aspirate
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.snapshot.bindings.syringe_clean; }
  override errorCode(error: unknown) { return error instanceof StandaloneCleanError ? PumpContextErrorCode.InvalidState : super.errorCode(error); }
}

export const standaloneCleanIntakePumpPolicy = Object.freeze(new StandaloneCleanIntakePumpPolicy());
