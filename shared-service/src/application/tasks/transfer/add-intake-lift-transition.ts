import type { ActiveAddProgress } from "../../../domain/active-action-progress.js";
import { SubprogressPositionReservation } from "../primitives/subprogress-position-reservation.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { AddIntakeLiftContext } from "../../actions/add-intake-lift.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

export class AddIntakeLiftReservation extends SubprogressPositionReservation<ActiveAddProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): AddIntakeLiftReservation {
    const context = AddIntakeLiftContext.create(input, fixed);
    return new AddIntakeLiftReservation(input, context, context.transfer.node_id, unit => ({ ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      transfer_progress: { ...context.transfer, pending_unit_id: unit.unit_id } }));
  }
}
