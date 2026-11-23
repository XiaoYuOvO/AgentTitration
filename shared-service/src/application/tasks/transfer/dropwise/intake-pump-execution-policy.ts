import { DropwiseIntakePumpReservation } from "./dropwise-intake-pump-transition.js";
import { DropwiseStage } from "../../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { type IntakePumpIdentityRequest, IntakePumpExecutionPolicy, type IntakePumpInput } from "../../primitives/index.js";

class DropwiseIntakePumpPolicy extends IntakePumpExecutionPolicy<ActionType.Dropwise> {
  override createReservation(input: IntakePumpInput): DropwiseIntakePumpReservation { return DropwiseIntakePumpReservation.create(input); }
  override matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Aspirate
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override inventoryId(task: SimulationTaskEntity): string { return task.value.progress?.dependency_versions.sources[0]?.inventory_id ?? ""; }
}

export const dropwiseIntakePumpPolicy = Object.freeze(new DropwiseIntakePumpPolicy());
