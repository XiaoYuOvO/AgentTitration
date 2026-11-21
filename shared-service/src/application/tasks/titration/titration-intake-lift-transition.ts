import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { settleControlledPosition } from "../core/controlled-position-settlement.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TitrationIntakeLiftContext } from "../../actions/titration-intake-lift.js";
import type { TitrationSourceParent } from "../../actions/titration-source-context.js";
import { createPositionUnit, positionIdentity, positionResources, positionTransition,
  requirePosition, reservePositionDevice, updatedPositionTask, WaterPositionErrorCode } from "../primitives/position-transition-support.js";
import type { PositionDispatchBinding, PositionTransition, PositionTransitionInput, PositionUnit, SavedPositionObservation } from "../primitives/position-transition-support.js";

export class TitrationIntakeLiftReservation {
  private constructor(private readonly before: TitrationIntakeLiftContext, readonly unit: PositionUnit<TitrationSourceParent>, readonly reservation: PositionTransition) { Object.freeze(this); }
  get resources() { return positionResources(this.unit.command); }
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): TitrationIntakeLiftReservation {
    const context = TitrationIntakeLiftContext.create(input, fixed), identity = positionIdentity(input.execution_identity), decision = context.decide();
    requirePosition(decision.kind === ExecutionUnitKind.Device, WaterPositionErrorCode.PreconditionFailed);
    const unit = createPositionUnit(context.task, decision.next_progress, context.transfer.node_id, decision.command, decision.dependency_versions, identity);
    const pending: TitrationSourceParent = { ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      transfer_progress: { ...context.transfer, pending_unit_id: unit.unit_id } };
    return new TitrationIntakeLiftReservation(context, unit, positionTransition(EffectCommitPhase.Reserve, unit, context,
      updatedPositionTask(context.task, pending, unit, input.now_ms), reservePositionDevice(context.device, unit.command), []));
  }
  settle(current: PositionTransitionInput, binding: PositionDispatchBinding, saved: SavedPositionObservation, commit_id: string): PositionTransition {
    return settleControlledPosition(this, this.before, current, binding, saved, commit_id);
  }
}
