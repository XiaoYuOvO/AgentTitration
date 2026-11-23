import type { ActiveDropwiseProgress } from "../../../../domain/active-action-progress.js";
import { SubprogressPositionReservation, positionAdvanceFor, type PositionTransitionInput } from "../../primitives/index.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { DropwiseDispenseLiftContext } from "../../../actions/dropwise/index.js";

export class DropwiseDispenseLiftReservation extends SubprogressPositionReservation<ActiveDropwiseProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): DropwiseDispenseLiftReservation {
    const context = DropwiseDispenseLiftContext.create(input, fixed);
    return new DropwiseDispenseLiftReservation(input, context, context.transfer.node_id, this.pendingTransfer(context));
  }
}

export const prepareDropwiseDispenseLiftAdvance = positionAdvanceFor(DropwiseDispenseLiftContext);
