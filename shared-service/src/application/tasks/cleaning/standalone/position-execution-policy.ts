import { StandaloneCleanError } from "../../../actions/cleaning/index.js";
import { StandaloneCleanPositionReservation } from "./standalone-clean-position-transition.js";
import { StandaloneCleanPositionQueryContext } from "./standalone-clean-position-query.js";
import { prepareStandaloneCleanPositionAdvance } from "./standalone-clean-position-advance.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../../contracts/src/simulation-commit.js";
import {
  type PositionTransitionInput, WaterPositionErrorCode, type PositionIdentityRequest, PositionExecutionPolicy,
  WaterPositionError,
} from "../../primitives/index.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { StandaloneCleanPostLiftReservation } from "./standalone-clean-lift-after-transition.js";
import { prepareStandaloneCleanLiftAdvance } from "./standalone-clean-lift-after-advance.js";

class StandaloneCleanPositionPolicy extends PositionExecutionPolicy<ActionType.Clean> {
  override createReservation(input: PositionTransitionInput): StandaloneCleanPositionReservation { return StandaloneCleanPositionReservation.create(input); }
  override createQuery(input: PositionTransitionInput): StandaloneCleanPositionQueryContext { return StandaloneCleanPositionQueryContext.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareStandaloneCleanPositionAdvance(input, commit_id, correlation); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Clean>): boolean {
    const value = task.value, progress = value.progress;
    if (value.task_version !== request.expected_task_version) return false;
    if (!progress) return (value.status === TaskStatus.Accepted || value.status === TaskStatus.Running)
      && value.plan.move_list[value.action_index]?.action === ActionType.Clean && value.action_ids[value.action_index] === request.identity.action_id && request.identity.action_index === value.action_index;
    return progress?.action === ActionType.Clean && !progress.completed
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id
      && (progress.stage === CleanStage.Inspect || progress.stage === CleanStage.Lift || progress.stage === CleanStage.Waste || progress.stage === CleanStage.Lower);
  }
  override errorCode(error: unknown) { return error instanceof StandaloneCleanError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

class StandaloneCleanPostLiftPolicy extends PositionExecutionPolicy<ActionType.Clean> {
  override createReservation(input: PositionTransitionInput): StandaloneCleanPostLiftReservation { return StandaloneCleanPostLiftReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareStandaloneCleanLiftAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Clean>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Clean && !progress.completed && progress.stage === CleanStage.PostLift
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof StandaloneCleanError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}

class StandaloneCleanQueryPolicy extends StandaloneCleanPositionPolicy {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Clean>): boolean {
    return task.value.progress?.action === ActionType.Clean && super.matches(task, request) && task.value.progress.stage !== CleanStage.Inspect;
  }
}

export const standaloneCleanPositionPolicy = Object.freeze(new StandaloneCleanPositionPolicy());

export const standaloneCleanQueryPolicy = Object.freeze(new StandaloneCleanQueryPolicy());

export const standaloneCleanPostLiftPolicy = Object.freeze(new StandaloneCleanPostLiftPolicy());
