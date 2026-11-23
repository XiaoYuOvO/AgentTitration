import { AddIntakePumpReservation } from "./add-intake-pump-transition.js";
import { AddStage } from "../../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { type IntakePumpIdentityRequest, IntakePumpExecutionPolicy, type IntakePumpInput } from "../../primitives/index.js";

class AddIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Add> {
  override createReservation(input: IntakePumpInput): AddIntakePumpReservation { return AddIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Aspirate
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.progress?.dependency_versions.sources[0]?.inventory_id ?? ""; }
}

export const addIntakePumpPolicy = Object.freeze(new AddIntakePumpPolicy());
