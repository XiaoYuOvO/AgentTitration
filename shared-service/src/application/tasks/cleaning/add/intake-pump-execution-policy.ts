import type { PreCleanAction } from "../../../actions/cleaning/index.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { type IntakePumpIdentityRequest, IntakePumpExecutionPolicy, type IntakePumpInput } from "../../primitives/index.js";
import { CleanIntakePumpReservation } from "./clean-intake-pump-transition.js";
import { cleanPumpRequestMatches } from "./clean-pump-execution.js";
import { cleanPumpPreparationCode } from "../shared/index.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { matchesAddPostCleanStage } from "./add-clean-stage-match.js";

class PreCleanIntakePumpPolicy extends IntakePumpExecutionPolicy<PreCleanAction> {
  override createReservation(input: IntakePumpInput): CleanIntakePumpReservation { return CleanIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<PreCleanAction>): boolean {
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

export const postCleanIntakePumpPolicy = Object.freeze(new PostCleanIntakePumpPolicy());

export const preCleanIntakePumpPolicy = Object.freeze(new PreCleanIntakePumpPolicy());
