import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { AddSourceContext } from "./add-source-context.js";
import type { AddSourceInput, AddSourcePositionDecision } from "./add-source-context.js";
import { TransferPositionError } from "./position-motion.js";

export type { AddSourceParent, AddSourcePositionDecision } from "./add-source-context.js";
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
export class AddSourcePositionContext extends AddSourceContext {
  static override create(input: AddSourceInput, fixed?: ValidatedTaskDefinition): AddSourcePositionContext {
    return this.fromParent(AddSourceContext.create(input, fixed));
  }
  static fromParent(context: AddSourceContext): AddSourcePositionContext {
    check([TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(context.transfer.stage));
    return new AddSourcePositionContext(context.definition, context.task, context.device, context.progress, context.transfer, context.depth_z);
  }
  decide(): AddSourcePositionDecision {
    return this.decidePosition();
  }
}
export function nextAddSourcePosition(input: AddSourceInput, definition?: ValidatedTaskDefinition): AddSourcePositionDecision {
  return AddSourcePositionContext.create(input, definition).decide();
}
