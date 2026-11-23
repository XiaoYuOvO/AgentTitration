import type { ActiveDropwiseProgress } from "../../../../domain/active-action-progress.js";
import { SubprogressPositionReservation, positionAdvanceFor, type PositionTransitionInput } from "../../primitives/index.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { DropwiseSourcePositionContext } from "../../../actions/dropwise/index.js";

export class DropwiseSourcePositionReservation extends SubprogressPositionReservation<ActiveDropwiseProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): DropwiseSourcePositionReservation {
    const context = DropwiseSourcePositionContext.create(input, fixed);
    return new DropwiseSourcePositionReservation(input, context, context.transfer.node_id, this.pendingTransfer(context));
  }
}

export const prepareDropwiseSourcePositionAdvance = positionAdvanceFor(DropwiseSourcePositionContext);
