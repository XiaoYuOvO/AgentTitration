import type { ActiveAddProgress, ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import type { DeliveredCleanProgress } from "../../actions/delivered-clean-progress.js";
import { isDeliveredCleanProgress } from "../../actions/delivered-clean-progress.js";
import { TitrationEndpointLiftReservation, prepareTitrationEndpointLiftAdvance } from "../titration/titration-endpoint-lift.js";
import { TitrationTargetPositionReservation, prepareTitrationTargetPositionAdvance } from "../titration/titration-target-position-transition.js";
import { TitrationTargetPositionQueryContext } from "../titration/titration-target-position-query.js";
import { TitrationIntakeLiftReservation } from "../titration/titration-intake-lift-transition.js";
import { prepareTitrationIntakeLiftAdvance } from "../titration/titration-intake-lift-advance.js";
import { TitrationSourcePositionReservation, prepareTitrationSourcePositionAdvance } from "../titration/titration-source-position-transition.js";
import { TitrationSourcePositionQueryContext } from "../titration/titration-source-position-query.js";
import { DeliveredPostCleanPostLiftReservation, prepareDeliveredPostCleanLiftAdvance } from "../cleaning/delivered-post-clean-lift-after-transition.js";
import { DeliveredPostCleanPositionReservation, prepareDeliveredPostCleanPositionAdvance } from "../cleaning/delivered-post-clean-position-transition.js";
import { DeliveredPostCleanPositionQueryContext } from "../cleaning/delivered-post-clean-position-query.js";
import { ShakePositionReservation, prepareShakeDwellAdvance } from "../actions/shake-position-transition.js";
import { DropwiseSourcePositionReservation, prepareDropwiseSourcePositionAdvance } from "../transfer/dropwise-source-position-transition.js";
import { DropwiseSourcePositionQueryContext } from "../transfer/dropwise-source-position-query.js";
import { DropwiseTargetPositionReservation, prepareDropwiseTargetPositionAdvance } from "../transfer/dropwise-target-position-transition.js";
import { DropwiseTargetPositionQueryContext } from "../transfer/dropwise-target-position-query.js";
import { DropwiseDispenseLiftReservation } from "../transfer/dropwise-dispense-lift-transition.js";
import { prepareDropwiseDispenseLiftAdvance } from "../transfer/dropwise-dispense-lift-advance.js";
import { DropwiseIntakeLiftReservation } from "../transfer/dropwise-intake-lift-transition.js";
import { prepareDropwiseIntakeLiftAdvance } from "../transfer/dropwise-intake-lift-advance.js";
import { StandaloneCleanPositionReservation } from "../cleaning/standalone-clean-position-transition.js";
import { StandaloneCleanPostLiftReservation } from "../cleaning/standalone-clean-lift-after-transition.js";
import { prepareStandaloneCleanLiftAdvance } from "../cleaning/standalone-clean-lift-after-advance.js";
import { StandaloneCleanPositionQueryContext } from "../cleaning/standalone-clean-position-query.js";
import { prepareStandaloneCleanPositionAdvance } from "../cleaning/standalone-clean-position-advance.js";
import { AddDispenseLiftReservation } from "../transfer/add-dispense-lift-transition.js";
import { prepareAddDispenseLiftAdvance } from "../transfer/add-dispense-lift-advance.js";
import { AddTargetPositionReservation } from "../transfer/add-target-position-transition.js";
import { prepareAddTargetPositionAdvance } from "../transfer/add-target-position-advance.js";
import { AddTargetPositionQueryContext } from "../transfer/add-target-position-query.js";
import { AddIntakeLiftReservation } from "../transfer/add-intake-lift-transition.js";
import { prepareAddIntakeLiftAdvance } from "../transfer/add-intake-lift-advance.js";
import { preparePostCleanLiftAdvance } from "../cleaning/post-clean-lift-advance.js";
import { AddSourcePositionReservation } from "../transfer/add-source-position-transition.js";
import { prepareAddSourcePositionAdvance } from "../transfer/add-source-position-advance.js";
import { AddSourcePositionQueryContext } from "../transfer/add-source-position-query.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import { prepareCleanPositionAdvance } from "../cleaning/clean-position-advance.js";
import { preparePostCleanPositionAdvance } from "../cleaning/post-clean-position-advance.js";
import { CleanPositionQueryContext } from "../cleaning/clean-position-query.js";
import { WaterPositionQueryContext } from "../transfer/water-position-query.js";
import type { PositionQueryContext } from "./position-query-support.js";
import { prepareWaterPositionAdvance } from "../transfer/water-position-advance.js";
import { CleanPositionReservation } from "../cleaning/clean-position-transition.js";
import type { PositionTransitionInput } from "./position-transition-support.js";
import { WaterPositionReservation } from "../transfer/water-position-transition.js";
import { CleanStage, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { AddStage, DropwiseStage, TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { CleanPositionError } from "../../actions/clean-position.js";
import { DropwiseIntakeError } from "../transfer/dropwise-intake-context.js";
import { StandaloneCleanError } from "../../actions/standalone-clean-context.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import { matchesTitrationSourcePhase } from "../../actions/titration-refill-source-state.js";
import { matchesTitrationTargetPhase } from "../../actions/titration-refill-target-state.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { PositionAction, PositionIdentityRequest } from "./position-execution.js";
import { WaterPositionError, WaterPositionErrorCode } from "./position-transition-support.js";

import { shakeDwellControlChanged } from "../actions/shake-task-control.js";

export abstract class PositionExecutionPolicy<A extends PositionAction> {
  advanceControlChanged(_before: SimulationTaskEntity, _current: SimulationTaskEntity | null): boolean { return false; }
  abstract createReservation(input: PositionTransitionInput): PositionReservation;
  abstract createQuery(input: PositionTransitionInput): PositionQueryContext;
  abstract prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft;
  abstract matches(task: SimulationTaskEntity, request: PositionIdentityRequest<A>): boolean;
  errorCode(error: unknown) { return error instanceof WaterPositionError ? error.code : null; }
}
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
class WaterPositionPolicy extends PositionExecutionPolicy<ActionType.Water> {
  override createReservation(input: PositionTransitionInput): WaterPositionReservation { return WaterPositionReservation.create(input); }
  override createQuery(input: PositionTransitionInput): WaterPositionQueryContext { return WaterPositionQueryContext.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareWaterPositionAdvance(input, commit_id, correlation); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Water>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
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
class PreCleanPositionPolicy extends PositionExecutionPolicy<ActionType.Add> {
  override createReservation(input: PositionTransitionInput): CleanPositionReservation { return CleanPositionReservation.create(input); }
  override createQuery(input: PositionTransitionInput): CleanPositionQueryContext { return CleanPositionQueryContext.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareCleanPositionAdvance(input, commit_id, correlation); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PreClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
function matchesPostCleanPosition(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add | ActionType.Dropwise | ActionType.Titrate>,
  progress: ActiveAddProgress | DeliveredCleanProgress) {
  const clean = progress.clean_progress;
  return task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
    && progress.action_index === request.identity.action_index && clean !== null && clean.node_id === request.identity.node_id
    && (clean.stage === CleanStage.Inspect || clean.stage === CleanStage.Lift || clean.stage === CleanStage.Waste || clean.stage === CleanStage.Lower);
}
class PostCleanPositionPolicy extends PositionExecutionPolicy<ActionType.Add> {
  override createReservation(input: PositionTransitionInput): CleanPositionReservation { return CleanPositionReservation.createPost(input); }
  override createQuery(input: PositionTransitionInput): CleanPositionQueryContext { return CleanPositionQueryContext.createPost(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return preparePostCleanPositionAdvance(input, commit_id, correlation); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    if (progress?.action !== ActionType.Add || progress.completed || progress.stage !== AddStage.PostClean) return false;
    return matchesPostCleanPosition(task, request, progress);
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class PostCleanPostLiftPolicy extends PositionExecutionPolicy<ActionType.Add> {
  override createReservation(input: PositionTransitionInput): CleanPositionReservation { return CleanPositionReservation.createPostLift(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return preparePostCleanLiftAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PostClean
      && progress.clean_progress?.stage === CleanStage.PostLift && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.clean_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class PostCleanQueryPolicy extends PostCleanPositionPolicy {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return super.matches(task, request) && progress?.action === ActionType.Add && !progress.completed && progress.clean_progress?.stage !== CleanStage.Inspect;
  }
}
class AddSourcePositionPolicy extends PositionExecutionPolicy<ActionType.Add> {
  override createReservation(input: PositionTransitionInput): AddSourcePositionReservation { return AddSourcePositionReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareAddSourcePositionAdvance(input, commit_id, correlation); }
  override createQuery(input: PositionTransitionInput): AddSourcePositionQueryContext { return AddSourcePositionQueryContext.create(input); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Source
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class DropwiseSourcePositionPolicy extends PositionExecutionPolicy<ActionType.Dropwise> {
  override createReservation(input: PositionTransitionInput): DropwiseSourcePositionReservation { return DropwiseSourcePositionReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareDropwiseSourcePositionAdvance(input, commit_id, correlation); }
  override createQuery(input: PositionTransitionInput): DropwiseSourcePositionQueryContext { return DropwiseSourcePositionQueryContext.create(input); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Source
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class DeliveredPostCleanPositionPolicy extends PositionExecutionPolicy<ActionType.Dropwise | ActionType.Titrate> {
  override createReservation(input: PositionTransitionInput): DeliveredPostCleanPositionReservation { return DeliveredPostCleanPositionReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareDeliveredPostCleanPositionAdvance(input, commit_id, correlation); }
  override createQuery(input: PositionTransitionInput): DeliveredPostCleanPositionQueryContext { return DeliveredPostCleanPositionQueryContext.create(input); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise | ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    if (!isDeliveredCleanProgress(progress, request.identity)) return false;
    return matchesPostCleanPosition(task, request, progress);
  }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class DeliveredPostCleanPostLiftPolicy extends PositionExecutionPolicy<ActionType.Dropwise | ActionType.Titrate> {
  override createReservation(input: PositionTransitionInput): DeliveredPostCleanPostLiftReservation { return DeliveredPostCleanPostLiftReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareDeliveredPostCleanLiftAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise | ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return isDeliveredCleanProgress(progress, request.identity)
      && progress.clean_progress?.stage === CleanStage.PostLift && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.clean_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const deliveredPostCleanPostLiftPolicy = Object.freeze(new DeliveredPostCleanPostLiftPolicy());
class DeliveredPostCleanQueryPolicy extends DeliveredPostCleanPositionPolicy {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise | ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return super.matches(task, request) && isDeliveredCleanProgress(progress, request.identity) && progress.clean_progress?.stage !== CleanStage.Inspect;
  }
}
export const deliveredPostCleanPositionPolicy = Object.freeze(new DeliveredPostCleanPositionPolicy());
export const deliveredPostCleanQueryPolicy = Object.freeze(new DeliveredPostCleanQueryPolicy());
export const dropwiseSourcePositionPolicy = Object.freeze(new DropwiseSourcePositionPolicy());
class TitrationSourcePositionPolicy extends PositionExecutionPolicy<ActionType.Titrate> {
  override createReservation(input: PositionTransitionInput): TitrationSourcePositionReservation { return TitrationSourcePositionReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareTitrationSourcePositionAdvance(input, commit_id, correlation); }
  override createQuery(input: PositionTransitionInput): TitrationSourcePositionQueryContext { return TitrationSourcePositionQueryContext.create(input); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationSourcePhase(progress, TitrationStage.Source)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const titrationSourcePositionPolicy = Object.freeze(new TitrationSourcePositionPolicy());
function matchesTitrationLiftRequest(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Titrate>,
  progress: ActiveTitrationProgress, node_id: string): boolean {
  const { identity } = request;
  return task.value.task_version === request.expected_task_version && progress.action_id === identity.action_id
    && progress.action_index === identity.action_index && node_id === identity.node_id && progress.vision_session_id === identity.vision_session_id;
}

class TitrationIntakeLiftPolicy extends PositionExecutionPolicy<ActionType.Titrate> {
  override createReservation(input: PositionTransitionInput): TitrationIntakeLiftReservation { return TitrationIntakeLiftReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareTitrationIntakeLiftAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationSourcePhase(progress, TitrationStage.Aspirate)
      && progress.transfer_progress?.stage === TransferStage.PostLift && matchesTitrationLiftRequest(task, request, progress, progress.transfer_progress.node_id);
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const titrationIntakeLiftPolicy = Object.freeze(new TitrationIntakeLiftPolicy());
class TitrationTargetPositionPolicy extends PositionExecutionPolicy<ActionType.Titrate> {
  override createReservation(input: PositionTransitionInput): TitrationTargetPositionReservation { return TitrationTargetPositionReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareTitrationTargetPositionAdvance(input, commit_id, correlation); }
  override createQuery(input: PositionTransitionInput): TitrationTargetPositionQueryContext { return TitrationTargetPositionQueryContext.create(input); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationTargetPhase(progress)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const titrationTargetPositionPolicy = Object.freeze(new TitrationTargetPositionPolicy());
class TitrationEndpointLiftPolicy extends PositionExecutionPolicy<ActionType.Titrate> {
  override createReservation(input: PositionTransitionInput): TitrationEndpointLiftReservation { return TitrationEndpointLiftReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareTitrationEndpointLiftAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && progress.stage === TitrationStage.PostClean
      && progress.transfer_progress?.stage === TransferStage.Done && matchesTitrationLiftRequest(task, request, progress, progress.node_id);
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const titrationEndpointLiftPolicy = Object.freeze(new TitrationEndpointLiftPolicy());
class DropwiseTargetPositionPolicy extends PositionExecutionPolicy<ActionType.Dropwise> {
  override createReservation(input: PositionTransitionInput): DropwiseTargetPositionReservation { return DropwiseTargetPositionReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareDropwiseTargetPositionAdvance(input, commit_id, correlation); }
  override createQuery(input: PositionTransitionInput): DropwiseTargetPositionQueryContext { return DropwiseTargetPositionQueryContext.create(input); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Target
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const dropwiseTargetPositionPolicy = Object.freeze(new DropwiseTargetPositionPolicy());
class DropwiseIntakeLiftPolicy extends PositionExecutionPolicy<ActionType.Dropwise> {
  override createReservation(input: PositionTransitionInput): DropwiseIntakeLiftReservation { return DropwiseIntakeLiftReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareDropwiseIntakeLiftAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Aspirate
      && progress.transfer_progress?.stage === TransferStage.PostLift && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const dropwiseIntakeLiftPolicy = Object.freeze(new DropwiseIntakeLiftPolicy());
class DropwiseDispenseLiftPolicy extends PositionExecutionPolicy<ActionType.Dropwise> {
  override createReservation(input: PositionTransitionInput): DropwiseDispenseLiftReservation { return DropwiseDispenseLiftReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareDropwiseDispenseLiftAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Dispense
      && progress.transfer_progress?.stage === TransferStage.PostLift && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const dropwiseDispenseLiftPolicy = Object.freeze(new DropwiseDispenseLiftPolicy());
class AddIntakeLiftPolicy extends PositionExecutionPolicy<ActionType.Add> {
  override createReservation(input: PositionTransitionInput): AddIntakeLiftReservation { return AddIntakeLiftReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareAddIntakeLiftAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Aspirate
      && progress.transfer_progress?.stage === TransferStage.PostLift && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class AddTargetPositionPolicy extends PositionExecutionPolicy<ActionType.Add> {
  override createReservation(input: PositionTransitionInput): AddTargetPositionReservation { return AddTargetPositionReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareAddTargetPositionAdvance(input, commit_id, correlation); }
  override createQuery(input: PositionTransitionInput): AddTargetPositionQueryContext { return AddTargetPositionQueryContext.create(input); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Target
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class AddDispenseLiftPolicy extends PositionExecutionPolicy<ActionType.Add> {
  override createReservation(input: PositionTransitionInput): AddDispenseLiftReservation { return AddDispenseLiftReservation.create(input); }
  override prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareAddDispenseLiftAdvance(input, commit_id, correlation); }
  override createQuery(_input: PositionTransitionInput): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Dispense
      && progress.transfer_progress?.stage === TransferStage.PostLift && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const addDispenseLiftPolicy = Object.freeze(new AddDispenseLiftPolicy());
export const addTargetPositionPolicy = Object.freeze(new AddTargetPositionPolicy());
export const addIntakeLiftPolicy = Object.freeze(new AddIntakeLiftPolicy());
export const addSourcePositionPolicy = Object.freeze(new AddSourcePositionPolicy());
export const shakePositionPolicy = Object.freeze(new ShakePositionPolicy());
export const waterPositionPolicy = Object.freeze(new WaterPositionPolicy());
export const postCleanPositionPolicy = Object.freeze(new PostCleanPositionPolicy());
export const postCleanPostLiftPolicy = Object.freeze(new PostCleanPostLiftPolicy());
export const postCleanQueryPolicy = Object.freeze(new PostCleanQueryPolicy());
export const preCleanPositionPolicy = Object.freeze(new PreCleanPositionPolicy());
export const standaloneCleanPositionPolicy = Object.freeze(new StandaloneCleanPositionPolicy());
export const standaloneCleanQueryPolicy = Object.freeze(new StandaloneCleanQueryPolicy());
export const standaloneCleanPostLiftPolicy = Object.freeze(new StandaloneCleanPostLiftPolicy());

export type PositionReservation = TitrationEndpointLiftReservation | TitrationTargetPositionReservation | TitrationIntakeLiftReservation | TitrationSourcePositionReservation | DeliveredPostCleanPostLiftReservation | DeliveredPostCleanPositionReservation | DropwiseDispenseLiftReservation | DropwiseTargetPositionReservation | DropwiseIntakeLiftReservation | DropwiseSourcePositionReservation | ShakePositionReservation | StandaloneCleanPositionReservation | StandaloneCleanPostLiftReservation | WaterPositionReservation | CleanPositionReservation | AddSourcePositionReservation | AddIntakeLiftReservation | AddTargetPositionReservation | AddDispenseLiftReservation;
