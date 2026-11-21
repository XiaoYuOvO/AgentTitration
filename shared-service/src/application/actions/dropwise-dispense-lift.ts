import { DropwiseProgressSchema } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwiseTargetContext } from "./dropwise-target-context.js";
import type { DropwiseTargetInput, DropwiseTargetPositionDecision } from "./dropwise-target-context.js";
import { TransferPositionError } from "./position-motion.js";

const validProgress = createValidator(DropwiseProgressSchema);
export class DropwiseDispenseLiftContext extends DropwiseTargetContext {
  static override create(input: DropwiseTargetInput, fixed?: ValidatedTaskDefinition): DropwiseDispenseLiftContext {
    return this.captureStage(DropwiseTargetContext.createDispenseLift(input, fixed), TransferStage.PostLift);
  }
  static createDone(input: DropwiseTargetInput, fixed?: ValidatedTaskDefinition): DropwiseDispenseLiftContext {
    return this.captureStage(DropwiseTargetContext.createDispenseLift(input, fixed), TransferStage.Done);
  }
  private static captureStage(context: DropwiseTargetContext, stage: TransferStage.PostLift | TransferStage.Done): DropwiseDispenseLiftContext {
    if (context.transfer.stage !== stage) throw new TransferPositionError();
    return new DropwiseDispenseLiftContext(context.definition, context.task, context.device, context.progress, context.transfer, context.target_tube);
  }
  override preconditionFailure(): DropwiseTargetPositionDecision | null {
    const device = this.checkPostLiftDevice();
    if (device.failure !== null) return device.failure;
    const { contents } = device;
    if (contents.source_id !== this.transfer.source_id || contents.batch_id !== this.transfer.batch_id
      || BigInt(contents.volume_nl.numerator) > BigInt(this.definition.snapshot.actions.syringe_capacity_nl) * BigInt(contents.volume_nl.denominator)) return this.pause(PauseReason.PreconditionFailed);
    return null;
  }
  decide(): DropwiseTargetPositionDecision {
    return this.decidePosition(validProgress);
  }
}
export function nextDropwiseDispenseLift(input: DropwiseTargetInput, definition?: ValidatedTaskDefinition): DropwiseTargetPositionDecision {
  return DropwiseDispenseLiftContext.create(input, definition).decide();
}
