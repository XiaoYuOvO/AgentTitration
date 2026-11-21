import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { AddTargetContext } from "./add-target-context.js";
import type { AddTargetInput, AddTargetPositionDecision } from "./add-target-context.js";
import { TransferPositionError } from "./position-motion.js";

export type { AddTargetParent, AddTargetPositionDecision } from "./add-target-context.js";
export type AddTargetPositionInput = AddTargetInput;
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
export class AddTargetPositionContext extends AddTargetContext {
  static override create(input: AddTargetPositionInput, fixed?: ValidatedTaskDefinition): AddTargetPositionContext {
    return this.fromParent(AddTargetContext.create(input, fixed));
  }
  static fromParent(context: AddTargetContext): AddTargetPositionContext {
    check([TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(context.transfer.stage));
    return new AddTargetPositionContext(context.definition, context.task, context.device, context.progress, context.transfer, context.target_tube);
  }
  decide(): AddTargetPositionDecision {
    return this.decidePosition();
  }
}
export function nextAddTargetPosition(input: AddTargetPositionInput, fixed?: ValidatedTaskDefinition): AddTargetPositionDecision {
  return AddTargetPositionContext.create(input, fixed).decide();
}
