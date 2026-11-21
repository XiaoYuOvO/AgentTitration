import { DropwiseProgressSchema } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { wholeStepsIn } from "../../domain/intake-volume.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwiseSourceContext } from "./dropwise-source-context.js";
import type { DropwiseSourceInput, DropwiseSourcePositionDecision } from "./dropwise-source-context.js";
import { TransferPositionError } from "./position-motion.js";

const validProgress = createValidator(DropwiseProgressSchema);
export class DropwiseIntakeLiftContext extends DropwiseSourceContext {
  static override create(input: DropwiseSourceInput, fixed?: ValidatedTaskDefinition): DropwiseIntakeLiftContext {
    return DropwiseIntakeLiftContext.fromParent(DropwiseSourceContext.createIntakeLift(input, fixed), TransferStage.PostLift);
  }
  static createDone(input: DropwiseSourceInput, fixed?: ValidatedTaskDefinition): DropwiseIntakeLiftContext {
    return DropwiseIntakeLiftContext.fromParent(DropwiseSourceContext.createIntakeLift(input, fixed), TransferStage.Done);
  }
  static fromParent(context: DropwiseSourceContext, stage: TransferStage.PostLift | TransferStage.Done = TransferStage.PostLift): DropwiseIntakeLiftContext {
    if (context.transfer.stage !== stage) throw new TransferPositionError();
    return new DropwiseIntakeLiftContext(context.definition, context.task, context.device, context.progress, context.transfer, context.depth_z);
  }
  override preconditionFailure(): DropwiseSourcePositionDecision | null {
    const device = this.checkPostLiftDevice();
    if (device.failure !== null) return device.failure;
    const { contents } = device;
    const calibration = this.definition.snapshot.calibrations.SYRINGE;
    const difference = adjustVolumeNl(contents.volume_nl, nominalVolumeNl(BigInt(this.transfer.confirmed_steps), calibration), -1);
    if (contents.source_id !== this.transfer.source_id || contents.batch_id !== this.transfer.batch_id || difference === null
      || wholeStepsIn(difference, nominalVolumeNl(1n, calibration)) !== 0n
      || BigInt(contents.volume_nl.numerator) > BigInt(this.definition.snapshot.actions.syringe_capacity_nl) * BigInt(contents.volume_nl.denominator)) return this.pause(PauseReason.PreconditionFailed);
    return null;
  }
  decide(): DropwiseSourcePositionDecision {
    return this.decidePosition(validProgress);
  }
}
export function nextDropwiseIntakeLift(input: DropwiseSourceInput, definition?: ValidatedTaskDefinition): DropwiseSourcePositionDecision {
  return DropwiseIntakeLiftContext.create(input, definition).decide();
}
