import type { ActiveDropwiseProgress } from "../../../../domain/active-action-progress.js";
import { SubprogressPositionReservation, positionAdvanceFor, type PositionTransitionInput } from "../../primitives/index.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { DropwiseTargetPositionContext } from "../../../actions/dropwise/index.js";

export class DropwiseTargetPositionReservation extends SubprogressPositionReservation<ActiveDropwiseProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): DropwiseTargetPositionReservation {
    const context = DropwiseTargetPositionContext.create(input, fixed);
    return new DropwiseTargetPositionReservation(input, context, context.transfer.node_id, this.pendingTransfer(context));
  }
}

export const prepareDropwiseTargetPositionAdvance = positionAdvanceFor(DropwiseTargetPositionContext);
