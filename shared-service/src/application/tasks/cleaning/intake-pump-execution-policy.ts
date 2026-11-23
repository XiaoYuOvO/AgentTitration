import { StandaloneCleanError, isDeliveredCleanProgress } from "../../actions/cleaning/index.js";
import { StandaloneCleanIntakePumpReservation } from "./standalone-clean-intake-pump-transition.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { PumpContextErrorCode } from "../../actions/transfer/index.js";
import { type IntakePumpIdentityRequest, IntakePumpExecutionPolicy, type IntakePumpInput } from "../primitives/index.js";
import { CleanIntakePumpReservation } from "./clean-intake-pump-transition.js";
import { cleanPumpRequestMatches, cleanPumpPreparationCode } from "./clean-pump-execution.js";
import { matchesAddPostCleanStage } from "./clean-boundary-stages.js";
import { DeliveredPostCleanIntakePumpReservation } from "./delivered-post-clean-intake-pump-transition.js";
import { DropwiseIntakeError } from "../../actions/dropwise/index.js";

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

class PreCleanIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Add> {
  override createReservation(input: IntakePumpInput): CleanIntakePumpReservation { return CleanIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Add>): boolean {
    return cleanPumpRequestMatches(task, request);
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.snapshot.bindings.syringe_clean; }
  override errorCode(error: unknown) { return cleanPumpPreparationCode(error); }
}

class PostCleanIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Add> {
  override createReservation(input: IntakePumpInput): CleanIntakePumpReservation { return CleanIntakePumpReservation.createPost(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Add>): boolean {
    return matchesAddPostCleanStage(task, request, CleanStage.Aspirate);
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.snapshot.bindings.syringe_clean; }
  override errorCode(error: unknown) { return cleanPumpPreparationCode(error); }
}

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

export const postCleanIntakePumpPolicy = Object.freeze(new PostCleanIntakePumpPolicy());

export const preCleanIntakePumpPolicy = Object.freeze(new PreCleanIntakePumpPolicy());

export const standaloneCleanIntakePumpPolicy = Object.freeze(new StandaloneCleanIntakePumpPolicy());
