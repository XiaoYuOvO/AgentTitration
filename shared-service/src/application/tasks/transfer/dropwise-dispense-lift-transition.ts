import type { ActiveDropwiseProgress } from "../../../domain/active-action-progress.js";
import { SubprogressPositionReservation } from "../primitives/subprogress-position-reservation.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DropwiseDispenseLiftContext } from "../../actions/dropwise-dispense-lift.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

export class DropwiseDispenseLiftReservation extends SubprogressPositionReservation<ActiveDropwiseProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): DropwiseDispenseLiftReservation {
    const context = DropwiseDispenseLiftContext.create(input, fixed);
    return new DropwiseDispenseLiftReservation(input, context, context.transfer.node_id, unit => ({ ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      transfer_progress: { ...context.transfer, pending_unit_id: unit.unit_id } }));
  }
}
