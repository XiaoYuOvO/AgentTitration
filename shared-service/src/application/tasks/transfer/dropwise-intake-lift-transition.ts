import { SubprogressPositionReservation } from "../primitives/subprogress-position-reservation.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DropwiseIntakeLiftContext } from "../../actions/dropwise-intake-lift.js";
import type { DropwiseSourceParent } from "../../actions/dropwise-source-context.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

export class DropwiseIntakeLiftReservation extends SubprogressPositionReservation<DropwiseSourceParent> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): DropwiseIntakeLiftReservation {
    const context = DropwiseIntakeLiftContext.create(input, fixed);
    return new DropwiseIntakeLiftReservation(input, context, context.transfer.node_id, unit => ({ ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      transfer_progress: { ...context.transfer, pending_unit_id: unit.unit_id } }));
  }
}
