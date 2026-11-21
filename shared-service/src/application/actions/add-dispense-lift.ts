import { AddProgressSchema } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { AddTargetContext } from "./add-target-context.js";
import type { AddTargetInput, AddTargetPositionDecision } from "./add-target-context.js";
import { TransferPositionError } from "./position-motion.js";

const validProgress = createValidator(AddProgressSchema);
export class AddDispenseLiftContext extends AddTargetContext {
  static override create(input: AddTargetInput, fixed?: ValidatedTaskDefinition): AddDispenseLiftContext {
    return AddDispenseLiftContext.captureStage(AddTargetContext.createDispenseLift(input, fixed), TransferStage.PostLift);
  }
  static createDone(input: AddTargetInput, fixed?: ValidatedTaskDefinition): AddDispenseLiftContext {
    return AddDispenseLiftContext.captureStage(AddTargetContext.createDispenseLift(input, fixed), TransferStage.Done);
  }
  private static captureStage(context: AddTargetContext, stage: TransferStage.PostLift | TransferStage.Done): AddDispenseLiftContext {
    if (context.transfer.stage !== stage) throw new TransferPositionError();
    return new AddDispenseLiftContext(context.definition, context.task, context.device, context.progress, context.transfer, context.target_tube);
  }
  override preconditionFailure(): AddTargetPositionDecision | null {
    const device = this.checkPostLiftDevice();
    if (device.failure !== null) return device.failure;
    const { contents } = device;
    if (contents.source_id !== this.transfer.source_id || contents.batch_id !== this.transfer.batch_id || BigInt(contents.volume_nl.numerator) !== 0n) return this.pause(PauseReason.PreconditionFailed);
    return null;
  }
  decide(): AddTargetPositionDecision {
    return this.decidePosition(validProgress);
  }
}
export function nextAddDispenseLift(input: AddTargetInput, definition?: ValidatedTaskDefinition): AddTargetPositionDecision {
  return AddDispenseLiftContext.create(input, definition).decide();
}
