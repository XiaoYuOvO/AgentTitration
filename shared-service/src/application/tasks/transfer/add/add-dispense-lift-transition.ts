import type { ActiveAddProgress } from "../../../../domain/active-action-progress.js";
import { SubprogressPositionReservation, positionAdvanceFor, type PositionTransitionInput } from "../../primitives/index.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { AddDispenseLiftContext } from "../../../actions/add/index.js";

export class AddDispenseLiftReservation extends SubprogressPositionReservation<ActiveAddProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): AddDispenseLiftReservation {
    const context = AddDispenseLiftContext.create(input, fixed);
    return new AddDispenseLiftReservation(input, context, context.transfer.node_id, this.pendingTransfer(context));
  }
}

export const prepareAddDispenseLiftAdvance = positionAdvanceFor(AddDispenseLiftContext);
