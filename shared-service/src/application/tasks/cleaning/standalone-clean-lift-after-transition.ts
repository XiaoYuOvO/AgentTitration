import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { StandaloneCleanLiftAfterContext } from "../../actions/standalone-clean-lift-after.js";
import { settleControlledPosition } from "../core/controlled-position-settlement.js";
import { createPositionUnit, positionIdentity, positionResources, positionTransition,
  requirePosition, reservePositionDevice, updatedPositionTask, WaterPositionErrorCode } from "../primitives/position-transition-support.js";
import type { PositionDispatchBinding, PositionTransition, PositionTransitionInput, PositionUnit, SavedPositionObservation } from "../primitives/position-transition-support.js";

type Progress = StandaloneCleanLiftAfterContext["progress"];
export class StandaloneCleanLiftAfterReservation {
  private constructor(private readonly before: StandaloneCleanLiftAfterContext, readonly unit: PositionUnit<Progress>, readonly reservation: PositionTransition) { Object.freeze(this); }
  get resources() { return positionResources(this.unit.command); }
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): StandaloneCleanLiftAfterReservation {
    const before = StandaloneCleanLiftAfterContext.create(input, fixed), identity = positionIdentity(input.execution_identity), decision = before.decide();
    requirePosition(decision.kind === ExecutionUnitKind.Device, WaterPositionErrorCode.PreconditionFailed);
    const unit = createPositionUnit(before.task, decision.next_progress, before.progress.node_id, decision.command, decision.dependency_versions, identity);
    const pending: Progress = { ...before.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions };
    return new StandaloneCleanLiftAfterReservation(before, unit, positionTransition(EffectCommitPhase.Reserve, unit, before,
      updatedPositionTask(before.task, pending, unit, input.now_ms), reservePositionDevice(before.device, unit.command), []));
  }
  settle(current: PositionTransitionInput, binding: PositionDispatchBinding, saved: SavedPositionObservation, commit_id: string): PositionTransition {
    return settleControlledPosition(this, this.before, current, binding, saved, commit_id);
  }
}
