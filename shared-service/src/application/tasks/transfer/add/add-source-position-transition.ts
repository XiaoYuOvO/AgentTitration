import type { ActiveAddProgress } from "../../../../domain/active-action-progress.js";
import { SubprogressPositionReservation, positionAdvanceFor, type PositionTransitionInput } from "../../primitives/index.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { AddSourcePositionContext } from "../../../actions/add/index.js";

export class AddSourcePositionReservation extends SubprogressPositionReservation<ActiveAddProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): AddSourcePositionReservation {
    const context = AddSourcePositionContext.create(input, fixed);
    return new AddSourcePositionReservation(input, context, context.transfer.node_id, this.pendingTransfer(context));
  }
}

export const prepareAddSourcePositionAdvance = positionAdvanceFor(AddSourcePositionContext);
