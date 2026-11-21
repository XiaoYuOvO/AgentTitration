import type { ActiveAddProgress } from "../../../domain/active-action-progress.js";
import { SubprogressPositionReservation } from "../primitives/subprogress-position-reservation.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { AddDispenseLiftContext } from "../../actions/add-dispense-lift.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

export class AddDispenseLiftReservation extends SubprogressPositionReservation<ActiveAddProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): AddDispenseLiftReservation {
    const context = AddDispenseLiftContext.create(input, fixed);
    return new AddDispenseLiftReservation(input, context, context.transfer.node_id, unit => ({ ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      transfer_progress: { ...context.transfer, pending_unit_id: unit.unit_id } }));
  }
}
