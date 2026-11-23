import type { ActiveAddProgress } from "../../../../domain/active-action-progress.js";
import { SubprogressPositionReservation, positionAdvanceFor, type PositionTransitionInput } from "../../primitives/index.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { AddTargetPositionContext } from "../../../actions/add/index.js";

export class AddTargetPositionReservation extends SubprogressPositionReservation<ActiveAddProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): AddTargetPositionReservation {
    const context = AddTargetPositionContext.create(input, fixed);
    return new AddTargetPositionReservation(input, context, context.transfer.node_id, this.pendingTransfer(context));
  }
}

export const prepareAddTargetPositionAdvance = positionAdvanceFor(AddTargetPositionContext);
