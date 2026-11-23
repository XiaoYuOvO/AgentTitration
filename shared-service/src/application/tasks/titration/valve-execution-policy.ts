import { TitrationIntakeValveReservation } from "./titration-intake-valve-transition.js";
import { type ValveInput, type ValveIdentityRequest, ValveExecutionPolicy } from "../primitives/index.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { matchesTitrationSourcePhase, matchesTitrationTargetPhase } from "../../actions/titration/index.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { TitrationDispenseValveReservation } from "./titration-dispense-valve-transition.js";

class TitrationIntakeValvePolicy extends ValveExecutionPolicy<ActionType.Titrate> {
  override createReservation(input: ValveInput): TitrationIntakeValveReservation { return TitrationIntakeValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationSourcePhase(progress, TitrationStage.Source)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
}

export const titrationIntakeValvePolicy = Object.freeze(new TitrationIntakeValvePolicy());

class TitrationDispenseValvePolicy extends ValveExecutionPolicy<ActionType.Titrate> {
  override createReservation(input: ValveInput): TitrationDispenseValveReservation { return TitrationDispenseValveReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: ValveIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationTargetPhase(progress)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
}

export const titrationDispenseValvePolicy = Object.freeze(new TitrationDispenseValvePolicy());
