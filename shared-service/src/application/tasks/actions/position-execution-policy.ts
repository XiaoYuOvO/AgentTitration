import { ShakePositionReservation, prepareShakeDwellAdvance } from "./shake-position-transition.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import {
  type PositionTransitionInput, WaterPositionError, WaterPositionErrorCode, type PositionIdentityRequest,
  PositionExecutionPolicy,
} from "../primitives/index.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { shakeDwellControlChanged } from "./shake-task-control.js";

class ShakePositionPolicy extends PositionExecutionPolicy<ActionType.Shake> {
  override createReservation(input: PositionTransitionInput): ShakePositionReservation { return ShakePositionReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareShakeDwellAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override advanceControlChanged(before: SimulationTaskEntity, current: SimulationTaskEntity | null): boolean {
    return shakeDwellControlChanged(before, current);
  }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Shake>): boolean {
    const value = task.value, progress = value.progress;
    if (value.task_version !== request.expected_task_version) return false;
    if (!progress) return (value.status === TaskStatus.Accepted || value.status === TaskStatus.Running)
      && value.plan.move_list[value.action_index]?.action === ActionType.Shake && value.action_ids[value.action_index] === request.identity.action_id && request.identity.action_index === value.action_index;
    return progress?.action === ActionType.Shake && !progress.completed
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.node_id === request.identity.node_id;
  }
}

export const shakePositionPolicy = Object.freeze(new ShakePositionPolicy());
