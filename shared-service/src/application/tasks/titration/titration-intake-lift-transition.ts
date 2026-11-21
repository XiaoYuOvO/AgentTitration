import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { SubprogressPositionReservation } from "../primitives/subprogress-position-reservation.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TitrationIntakeLiftContext } from "../../actions/titration-intake-lift.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

export class TitrationIntakeLiftReservation extends SubprogressPositionReservation<ActiveTitrationProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): TitrationIntakeLiftReservation {
    const context = TitrationIntakeLiftContext.create(input, fixed);
    return new TitrationIntakeLiftReservation(input, context, context.transfer.node_id, unit => ({ ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      transfer_progress: { ...context.transfer, pending_unit_id: unit.unit_id } }));
  }
}
