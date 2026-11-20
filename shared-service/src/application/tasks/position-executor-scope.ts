import { CleanStage, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { AddStage, DropwiseStage, TitrationStage } from "../../../../contracts/src/action-progress.js";
import { CleanPositionError } from "../actions/clean-position.js";
import { DropwiseIntakeError } from "./dropwise-intake-context.js";
import { StandaloneCleanError } from "../actions/standalone-clean-context.js";
import { TransferPositionError } from "../actions/position-motion.js";
import { matchesTitrationSourcePhase } from "../actions/titration-refill-source-state.js";
import { matchesTitrationTargetPhase } from "../actions/titration-refill-target-state.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { PositionAction, PositionIdentityRequest } from "./position-execution.js";
import { WaterPositionError, WaterPositionErrorCode } from "./position-transition-support.js";

import { shakeDwellControlChanged } from "./shake-task-control.js";

export abstract class PositionExecutorScope<A extends PositionAction> {
  advanceControlChanged(_before: SimulationTaskEntity, _current: SimulationTaskEntity | null): boolean { return false; }
  abstract matches(task: SimulationTaskEntity, request: PositionIdentityRequest<A>): boolean;
  errorCode(error: unknown) { return error instanceof WaterPositionError ? error.code : null; }
}
class ShakePositionScope extends PositionExecutorScope<ActionType.Shake> {
  override advanceControlChanged(before: SimulationTaskEntity, current: SimulationTaskEntity | null): boolean {
    return shakeDwellControlChanged(before, current);
  }
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Shake>): boolean {
    const value = task.value, progress = value.progress;
    if (value.task_version !== request.expected_task_version) return false;
    if (value.status === TaskStatus.Accepted) return value.progress === null && value.action_index === 0
      && value.plan.move_list[0]?.action === ActionType.Shake && value.action_ids[0] === request.identity.action_id && request.identity.action_index === 0;
    return progress?.action === ActionType.Shake && !progress.completed
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.node_id === request.identity.node_id;
  }
}
class WaterPositionScope extends PositionExecutorScope<ActionType.Water> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Water>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress?.node_id === request.identity.node_id;
  }
}
class StandaloneCleanPositionScope extends PositionExecutorScope<ActionType.Clean> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Clean>): boolean {
    const value = task.value, progress = value.progress;
    if (value.task_version !== request.expected_task_version) return false;
    if (value.status === TaskStatus.Accepted) return progress === null && value.action_index === 0
      && value.plan.move_list[0]?.action === ActionType.Clean && value.action_ids[0] === request.identity.action_id && request.identity.action_index === 0;
    return progress?.action === ActionType.Clean && !progress.completed
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id
      && (progress.stage === CleanStage.Inspect || progress.stage === CleanStage.Lift || progress.stage === CleanStage.Waste || progress.stage === CleanStage.Lower);
  }
  override errorCode(error: unknown) { return error instanceof StandaloneCleanError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class StandaloneCleanLiftAfterScope extends PositionExecutorScope<ActionType.Clean> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Clean>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Clean && !progress.completed && progress.stage === CleanStage.LiftAfter
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof StandaloneCleanError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class StandaloneCleanQueryScope extends StandaloneCleanPositionScope {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Clean>): boolean {
    return task.value.progress?.action === ActionType.Clean && super.matches(task, request) && task.value.progress.stage !== CleanStage.Inspect;
  }
}
class PreCleanPositionScope extends PositionExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PreClean
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class PostCleanPositionScope extends PositionExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    if (progress?.action !== ActionType.Add || progress.completed || progress.stage !== AddStage.PostClean) return false;
    const clean = progress.clean_progress;
    return task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && clean !== null && clean.node_id === request.identity.node_id
      && (clean.stage === CleanStage.Inspect || clean.stage === CleanStage.Lift || clean.stage === CleanStage.Waste || clean.stage === CleanStage.Lower);
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class PostCleanLiftAfterScope extends PositionExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PostClean
      && progress.clean_progress?.stage === CleanStage.LiftAfter && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.clean_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof CleanPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class PostCleanQueryScope extends PostCleanPositionScope {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return super.matches(task, request) && progress?.action === ActionType.Add && !progress.completed && progress.clean_progress?.stage !== CleanStage.Inspect;
  }
}
class AddSourcePositionScope extends PositionExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Source
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class DropwiseSourcePositionScope extends PositionExecutorScope<ActionType.Dropwise> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Source
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class DropwisePostCleanPositionScope extends PositionExecutorScope<ActionType.Dropwise> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    if (progress?.action !== ActionType.Dropwise || progress.completed || progress.stage !== DropwiseStage.PostClean) return false;
    const clean = progress.clean_progress;
    return task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && clean !== null && clean.node_id === request.identity.node_id
      && (clean.stage === CleanStage.Inspect || clean.stage === CleanStage.Lift || clean.stage === CleanStage.Waste || clean.stage === CleanStage.Lower);
  }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class DropwisePostCleanLiftAfterScope extends PositionExecutorScope<ActionType.Dropwise> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.PostClean
      && progress.clean_progress?.stage === CleanStage.LiftAfter && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.clean_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof DropwiseIntakeError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const dropwisePostCleanLiftAfterScope = Object.freeze(new DropwisePostCleanLiftAfterScope());
class DropwisePostCleanQueryScope extends DropwisePostCleanPositionScope {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return super.matches(task, request) && progress?.action === ActionType.Dropwise && !progress.completed && progress.clean_progress?.stage !== CleanStage.Inspect;
  }
}
export const dropwisePostCleanPositionScope = Object.freeze(new DropwisePostCleanPositionScope());
export const dropwisePostCleanQueryScope = Object.freeze(new DropwisePostCleanQueryScope());
export const dropwiseSourcePositionScope = Object.freeze(new DropwiseSourcePositionScope());
class TitrationSourcePositionScope extends PositionExecutorScope<ActionType.Titrate> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationSourcePhase(progress, TitrationStage.Source)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const titrationSourcePositionScope = Object.freeze(new TitrationSourcePositionScope());
class TitrationIntakeLiftScope extends PositionExecutorScope<ActionType.Titrate> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationSourcePhase(progress, TitrationStage.Aspirate)
      && progress.transfer_progress?.stage === TransferStage.LiftAfter && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress.node_id === request.identity.node_id && progress.vision_session_id === request.identity.vision_session_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const titrationIntakeLiftScope = Object.freeze(new TitrationIntakeLiftScope());
class TitrationTargetPositionScope extends PositionExecutorScope<ActionType.Titrate> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && matchesTitrationTargetPhase(progress)
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id
      && progress.vision_session_id === request.identity.vision_session_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const titrationTargetPositionScope = Object.freeze(new TitrationTargetPositionScope());
class TitrationEndpointLiftScope extends PositionExecutorScope<ActionType.Titrate> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Titrate>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Titrate && !progress.completed && progress.stage === TitrationStage.PostClean
      && progress.transfer_progress?.stage === TransferStage.Done && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.node_id === request.identity.node_id && progress.vision_session_id === request.identity.vision_session_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const titrationEndpointLiftScope = Object.freeze(new TitrationEndpointLiftScope());
class DropwiseTargetPositionScope extends PositionExecutorScope<ActionType.Dropwise> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Target
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const dropwiseTargetPositionScope = Object.freeze(new DropwiseTargetPositionScope());
class DropwiseIntakeLiftScope extends PositionExecutorScope<ActionType.Dropwise> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Aspirate
      && progress.transfer_progress?.stage === TransferStage.LiftAfter && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const dropwiseIntakeLiftScope = Object.freeze(new DropwiseIntakeLiftScope());
class DropwiseDispenseLiftScope extends PositionExecutorScope<ActionType.Dropwise> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Dropwise>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.Dispense
      && progress.transfer_progress?.stage === TransferStage.LiftAfter && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const dropwiseDispenseLiftScope = Object.freeze(new DropwiseDispenseLiftScope());
class AddIntakeLiftScope extends PositionExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Aspirate
      && progress.transfer_progress?.stage === TransferStage.LiftAfter && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class AddTargetPositionScope extends PositionExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Target
      && task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
      && progress.action_index === request.identity.action_index && progress.transfer_progress?.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
class AddDispenseLiftScope extends PositionExecutorScope<ActionType.Add> {
  override matches(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.Dispense
      && progress.transfer_progress?.stage === TransferStage.LiftAfter && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
      && progress.transfer_progress.node_id === request.identity.node_id;
  }
  override errorCode(error: unknown) { return error instanceof TransferPositionError ? WaterPositionErrorCode.InvalidState : super.errorCode(error); }
}
export const addDispenseLiftScope = Object.freeze(new AddDispenseLiftScope());
export const addTargetPositionScope = Object.freeze(new AddTargetPositionScope());
export const addIntakeLiftScope = Object.freeze(new AddIntakeLiftScope());
export const addSourcePositionScope = Object.freeze(new AddSourcePositionScope());
export const shakePositionScope = Object.freeze(new ShakePositionScope());
export const waterPositionScope = Object.freeze(new WaterPositionScope());
export const postCleanPositionScope = Object.freeze(new PostCleanPositionScope());
export const postCleanLiftAfterScope = Object.freeze(new PostCleanLiftAfterScope());
export const postCleanQueryScope = Object.freeze(new PostCleanQueryScope());
export const preCleanPositionScope = Object.freeze(new PreCleanPositionScope());
export const standaloneCleanPositionScope = Object.freeze(new StandaloneCleanPositionScope());
export const standaloneCleanQueryScope = Object.freeze(new StandaloneCleanQueryScope());
export const standaloneCleanLiftAfterScope = Object.freeze(new StandaloneCleanLiftAfterScope());
