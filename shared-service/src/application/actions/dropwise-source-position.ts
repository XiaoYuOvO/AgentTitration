import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwiseSourceContext } from "./dropwise-source-context.js";
import type { DropwiseSourceInput, DropwiseSourcePositionDecision } from "./dropwise-source-context.js";
import { TransferPositionError } from "./position-motion.js";

function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
export class DropwiseSourcePositionContext extends DropwiseSourceContext {
  static override create(input: DropwiseSourceInput, fixed?: ValidatedTaskDefinition): DropwiseSourcePositionContext {
    return this.fromParent(DropwiseSourceContext.create(input, fixed));
  }
  static fromParent(context: DropwiseSourceContext): DropwiseSourcePositionContext {
    check([TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(context.transfer.stage));
    return new DropwiseSourcePositionContext(context.definition, context.task, context.device, context.progress, context.transfer, context.depth_z);
  }
  decide(): DropwiseSourcePositionDecision {
    return this.decidePosition();
  }
}
export function nextDropwiseSourcePosition(input: DropwiseSourceInput, definition?: ValidatedTaskDefinition): DropwiseSourcePositionDecision {
  return DropwiseSourcePositionContext.create(input, definition).decide();
}
