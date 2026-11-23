import type { ActiveAddProgress } from "../../../../domain/active-action-progress.js";
import { SubprogressPositionReservation, positionAdvanceFor, type PositionTransitionInput } from "../../primitives/index.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { AddIntakeLiftContext } from "../../../actions/add/index.js";

export class AddIntakeLiftReservation extends SubprogressPositionReservation<ActiveAddProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): AddIntakeLiftReservation {
    const context = AddIntakeLiftContext.create(input, fixed);
    return new AddIntakeLiftReservation(input, context, context.transfer.node_id, this.pendingTransfer(context));
  }
}

export const prepareAddIntakeLiftAdvance = positionAdvanceFor(AddIntakeLiftContext);
