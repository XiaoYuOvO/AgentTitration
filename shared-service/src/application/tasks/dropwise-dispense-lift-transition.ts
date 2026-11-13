import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { EffectCommitPhase } from "../../../../contracts/src/simulation-commit.js";
import { sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwiseDispenseLiftContext } from "../actions/dropwise-dispense-lift.js";
import type { DropwiseTargetParent } from "../actions/dropwise-target-context.js";
import { createPositionUnit, positionIdentity, positionResources, positionTransition, projectPositionDevice,
  requirePosition, reservePositionDevice, updatedPositionTask, WaterPositionErrorCode } from "./position-transition-support.js";
import type { PositionDispatchBinding, PositionTransition, PositionTransitionInput, PositionUnit, SavedPositionObservation } from "./position-transition-support.js";

export class DropwiseDispenseLiftReservation {
  private constructor(private readonly before: DropwiseDispenseLiftContext, readonly unit: PositionUnit<DropwiseTargetParent>, readonly reservation: PositionTransition) { Object.freeze(this); }
  get resources() { return positionResources(this.unit.command); }
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): DropwiseDispenseLiftReservation {
    const context = DropwiseDispenseLiftContext.create(input, fixed), identity = positionIdentity(input.execution_identity), decision = context.decide();
    requirePosition(decision.kind === ExecutionUnitKind.Device, WaterPositionErrorCode.PreconditionFailed);
    const unit = createPositionUnit(context.task, decision.next_progress, context.transfer.node_id, decision.command, decision.dependency_versions, identity);
    const pending: DropwiseTargetParent = { ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      transfer_progress: { ...context.transfer, pending_unit_id: unit.unit_id } };
    return new DropwiseDispenseLiftReservation(context, unit, positionTransition(EffectCommitPhase.Reserve, unit, context,
      updatedPositionTask(context.task, pending, unit, input.now_ms), reservePositionDevice(context.device, unit.command), []));
  }
  settle(current: PositionTransitionInput, binding: PositionDispatchBinding, saved: SavedPositionObservation, commit_id: string): PositionTransition {
    const [taskChange, deviceChange] = this.reservation.changes;
    requirePosition(sameValue(current.task, taskChange.replacement) && sameValue(current.device, deviceChange.replacement));
    const device = projectPositionDevice(this.before.device, current.device, this.unit, binding, saved, commit_id);
    const progress: DropwiseTargetParent = { ...this.unit.next_progress, dependency_versions: this.before.dependencies(device) };
    return positionTransition(EffectCommitPhase.Settle, this.unit, current, updatedPositionTask(current.task, progress, null, current.now_ms), device, [saved.fact.event_id]);
  }
}
