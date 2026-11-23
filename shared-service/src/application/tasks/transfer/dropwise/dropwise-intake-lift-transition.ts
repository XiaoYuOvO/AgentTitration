import type { ActiveDropwiseProgress } from "../../../../domain/active-action-progress.js";
import { SubprogressPositionReservation, positionAdvanceFor, type PositionTransitionInput } from "../../primitives/index.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { DropwiseIntakeLiftContext } from "../../../actions/dropwise/index.js";

export class DropwiseIntakeLiftReservation extends SubprogressPositionReservation<ActiveDropwiseProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): DropwiseIntakeLiftReservation {
    const context = DropwiseIntakeLiftContext.create(input, fixed);
    return new DropwiseIntakeLiftReservation(input, context, context.transfer.node_id, this.pendingTransfer(context));
  }
}

export const prepareDropwiseIntakeLiftAdvance = positionAdvanceFor(DropwiseIntakeLiftContext);
