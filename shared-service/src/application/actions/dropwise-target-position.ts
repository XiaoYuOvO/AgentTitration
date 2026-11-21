import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwiseTargetContext } from "./dropwise-target-context.js";
import type { DropwiseTargetInput, DropwiseTargetPositionDecision } from "./dropwise-target-context.js";
import { TransferPositionError } from "./position-motion.js";

export class DropwiseTargetPositionContext extends DropwiseTargetContext {
  static override create(input: DropwiseTargetInput, fixed?: ValidatedTaskDefinition): DropwiseTargetPositionContext {
    return this.fromParent(DropwiseTargetContext.create(input, fixed));
  }
  static fromParent(context: DropwiseTargetContext): DropwiseTargetPositionContext {
    if (![TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(context.transfer.stage)) throw new TransferPositionError();
    return new DropwiseTargetPositionContext(context.definition, context.task, context.device, context.progress, context.transfer, context.target_tube);
  }
  decide(): DropwiseTargetPositionDecision {
    return this.decidePosition();
  }
}
export function nextDropwiseTargetPosition(input: DropwiseTargetInput, fixed?: ValidatedTaskDefinition): DropwiseTargetPositionDecision {
  return DropwiseTargetPositionContext.create(input, fixed).decide();
}
