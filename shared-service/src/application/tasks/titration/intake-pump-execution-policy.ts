import { TitrationIntakePumpReservation } from "./titration-intake-pump-transition.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { matchesTitrationSourcePhase } from "../../actions/titration/index.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { type IntakePumpIdentityRequest, IntakePumpExecutionPolicy, type IntakePumpInput } from "../primitives/index.js";

class TitrationIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Titrate> {
  override createReservation(input: IntakePumpInput): TitrationIntakePumpReservation { return TitrationIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationSourcePhase(progress, TitrationStage.Aspirate)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.progress?.dependency_versions.sources[0]?.inventory_id ?? ""; }
}

export const titrationIntakePumpPolicy = Object.freeze(new TitrationIntakePumpPolicy());
