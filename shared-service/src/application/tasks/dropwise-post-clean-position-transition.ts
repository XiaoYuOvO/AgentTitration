import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import { EffectCommitPhase } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationPositionAdvanceDraft } from "../../../../contracts/src/simulation-commit.js";
import { sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwisePostCleanPositionContext } from "../actions/dropwise-post-clean-position.js";
import type { DropwisePostCleanPositionParent } from "../actions/dropwise-post-clean-position.js";
import { TransferPositionDecisionKind } from "../actions/position-motion.js";
import { positionAdvanceDraft } from "./position-effect-draft.js";
import { createPositionUnit, positionIdentity, positionResources, positionTransition, projectPositionDevice,
  requirePosition, reservePositionDevice, updatedPositionTask, WaterPositionErrorCode } from "./position-transition-support.js";
import type { PositionDispatchBinding, PositionTransition, PositionTransitionInput, PositionUnit, SavedPositionObservation } from "./position-transition-support.js";

export class DropwisePostCleanPositionReservation {
  private constructor(private readonly before: DropwisePostCleanPositionContext, readonly unit: PositionUnit<DropwisePostCleanPositionParent>, readonly reservation: PositionTransition) { Object.freeze(this); }
  get resources() { return positionResources(this.unit.command); }
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): DropwisePostCleanPositionReservation {
    const context = DropwisePostCleanPositionContext.create(input, fixed), identity = positionIdentity(input.execution_identity), decision = context.decide();
    requirePosition(decision.kind === ExecutionUnitKind.Device, WaterPositionErrorCode.PreconditionFailed);
    const unit = createPositionUnit(context.task, decision.next_progress, context.clean.node_id, decision.command, decision.dependency_versions, identity);
    const pending: DropwisePostCleanPositionParent = { ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      clean_progress: { ...context.clean, pending_unit_id: unit.unit_id } };
    return new DropwisePostCleanPositionReservation(context, unit, positionTransition(EffectCommitPhase.Reserve, unit, context,
      updatedPositionTask(context.task, pending, unit, input.now_ms), reservePositionDevice(context.device, unit.command), []));
  }
  settle(current: PositionTransitionInput, binding: PositionDispatchBinding, saved: SavedPositionObservation, commit_id: string): PositionTransition {
    const [taskChange, deviceChange] = this.reservation.changes;
    requirePosition(sameValue(current.task, taskChange.replacement) && sameValue(current.device, deviceChange.replacement));
    const device = projectPositionDevice(this.before.device, current.device, this.unit, binding, saved, commit_id);
    const progress: DropwisePostCleanPositionParent = { ...this.unit.next_progress, dependency_versions: this.before.dependencies(device) };
    return positionTransition(EffectCommitPhase.Settle, this.unit, current, updatedPositionTask(current.task, progress, null, current.now_ms), device, [saved.fact.event_id]);
  }
}
export function prepareDropwisePostCleanPositionAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  const context = DropwisePostCleanPositionContext.create(input), decision = context.decide();
  requirePosition(decision.kind === TransferPositionDecisionKind.Advance, WaterPositionErrorCode.PreconditionFailed);
  return positionAdvanceDraft({ ...input, task: context.task, device: context.device }, decision.next_progress, commit_id, correlation);
}
