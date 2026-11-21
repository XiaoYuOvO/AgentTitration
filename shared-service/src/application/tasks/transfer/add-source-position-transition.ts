import type { ActiveAddProgress } from "../../../domain/active-action-progress.js";
import { SubprogressPositionReservation } from "../primitives/subprogress-position-reservation.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { AddSourcePositionContext } from "../../actions/add-source-position.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

export class AddSourcePositionReservation extends SubprogressPositionReservation<ActiveAddProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): AddSourcePositionReservation {
    const context = AddSourcePositionContext.create(input, fixed);
    return new AddSourcePositionReservation(input, context, context.transfer.node_id, unit => ({ ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      transfer_progress: { ...context.transfer, pending_unit_id: unit.unit_id } }));
  }
}
