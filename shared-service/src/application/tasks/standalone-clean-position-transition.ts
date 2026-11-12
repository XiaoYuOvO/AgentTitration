import { EffectCommitPhase } from "../../../../contracts/src/simulation-commit.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { StandaloneCleanPositionContext } from "../actions/standalone-clean-position.js";
import { intakeDependencyVersions } from "../actions/water-transfer-dependencies.js";
import { createPositionUnit, positionIdentity, positionResources, positionTransition, projectPositionDevice,
  requirePosition, reservePositionDevice, updatedPositionTask, WaterPositionErrorCode } from "./position-transition-support.js";
import type { PositionDispatchBinding, PositionTransition, PositionTransitionInput, PositionUnit, SavedPositionObservation } from "./position-transition-support.js";

type Progress = StandaloneCleanPositionContext["progress"];
export class StandaloneCleanPositionReservation {
  private constructor(private readonly before: StandaloneCleanPositionContext, readonly unit: PositionUnit<Progress>,
    readonly reservation: PositionTransition) { Object.freeze(this); }
  get resources() { return positionResources(this.unit.command); }
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): StandaloneCleanPositionReservation {
    const before = StandaloneCleanPositionContext.create(input, fixed), identity = positionIdentity(input.execution_identity), decision = before.decide();
    requirePosition(decision.kind === ExecutionUnitKind.Device, WaterPositionErrorCode.PreconditionFailed);
    const unit = createPositionUnit(before.task, decision.next_progress, before.progress.node_id, decision.command, decision.dependency_versions, identity);
    const pending: Progress = { ...before.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions };
    return new StandaloneCleanPositionReservation(before, unit, positionTransition(EffectCommitPhase.Reserve, unit, before,
      updatedPositionTask(before.task, pending, unit, input.now_ms), reservePositionDevice(before.device, unit.command), []));
  }
  settle(current: PositionTransitionInput, binding: PositionDispatchBinding, saved: SavedPositionObservation, commit_id: string): PositionTransition {
    const [task, device] = this.reservation.changes;
    requirePosition(sameValue(current.task, task.replacement) && sameValue(current.device, device.replacement));
    const projected = projectPositionDevice(this.before.device, current.device, this.unit, binding, saved, commit_id);
    const progress: Progress = { ...this.unit.next_progress, dependency_versions: intakeDependencyVersions(projected, []) };
    return positionTransition(EffectCommitPhase.Settle, this.unit, current,
      updatedPositionTask(current.task, progress, null, current.now_ms), projected, [saved.fact.event_id]);
  }
}
