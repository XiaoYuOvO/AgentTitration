import type { AddProgress } from "../../../../../contracts/src/action-progress.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { settleControlledPosition } from "../core/controlled-position-settlement.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { AddCleanPositionContext } from "../../actions/clean-position.js";
import { PostCleanPositionContext } from "../../actions/post-clean-position.js";
import { PostCleanLiftAfterContext } from "../../actions/post-clean-lift-after.js";
import { createPositionUnit, positionIdentity, positionResources, positionTransition,
  requirePosition, reservePositionDevice, updatedPositionTask, WaterPositionErrorCode } from "../primitives/position-transition-support.js";
import type { PositionDispatchBinding, PositionTransition, PositionTransitionInput, PositionUnit, SavedPositionObservation } from "../primitives/position-transition-support.js";

type Parent = Extract<AddProgress, { completed: false }>;
export class CleanPositionReservation {
  private constructor(private readonly before: AddCleanPositionContext, readonly unit: PositionUnit<Parent>, readonly reservation: PositionTransition) { Object.freeze(this); }
  get resources() { return positionResources(this.unit.command); }
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): CleanPositionReservation {
    return CleanPositionReservation.capture(AddCleanPositionContext.create(input, fixed), input);
  }
  static createPost(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): CleanPositionReservation {
    return CleanPositionReservation.capture(PostCleanPositionContext.create(input, fixed), input);
  }
  static createPostLift(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): CleanPositionReservation {
    return CleanPositionReservation.capture(PostCleanLiftAfterContext.create(input, fixed), input);
  }
  private static capture(context: AddCleanPositionContext, input: PositionTransitionInput): CleanPositionReservation {
    const identity = positionIdentity(input.execution_identity), decision = context.decide();
    requirePosition(decision.kind === ExecutionUnitKind.Device, WaterPositionErrorCode.PreconditionFailed);
    const next = decision.next_progress; requirePosition(!next.completed && next.clean_progress !== null);
    const unit = createPositionUnit(context.task, next, context.clean.node_id, decision.command, decision.dependency_versions, identity);
    const before = context;
    const pending: Parent = { ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      clean_progress: { ...context.clean, pending_unit_id: unit.unit_id } };
    return new CleanPositionReservation(before, unit, positionTransition(EffectCommitPhase.Reserve, unit, before,
      updatedPositionTask(before.task, pending, unit, input.now_ms), reservePositionDevice(before.device, unit.command), []));
  }
  settle(current: PositionTransitionInput, binding: PositionDispatchBinding, saved: SavedPositionObservation, commit_id: string): PositionTransition {
    return settleControlledPosition(this, this.before, current, binding, saved, commit_id);
  }
}
