import { AddProgressSchema } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { AddSourceContext } from "./add-source-context.js";
import type { AddSourceInput, AddSourcePositionDecision } from "./add-source-context.js";
import { TransferPositionError } from "./position-motion.js";

const validProgress = createValidator(AddProgressSchema);
export class AddIntakeLiftContext extends AddSourceContext {
  static override create(input: AddSourceInput, fixed?: ValidatedTaskDefinition): AddIntakeLiftContext {
    const context = AddSourceContext.createIntakeLift(input, fixed);
    return AddIntakeLiftContext.fromParent(context, TransferStage.PostLift);
  }
  static createDone(input: AddSourceInput, fixed?: ValidatedTaskDefinition): AddIntakeLiftContext {
    return AddIntakeLiftContext.fromParent(AddSourceContext.createIntakeLift(input, fixed), TransferStage.Done);
  }
  static fromParent(context: AddSourceContext, stage: TransferStage.PostLift | TransferStage.Done = TransferStage.PostLift): AddIntakeLiftContext {
    if (context.transfer.stage !== stage) throw new TransferPositionError();
    return new AddIntakeLiftContext(context.definition, context.task, context.device, context.progress, context.transfer, context.depth_z);
  }
  override preconditionFailure(): AddSourcePositionDecision | null {
    const device = this.checkPostLiftDevice();
    if (device.failure !== null) return device.failure;
    const { contents } = device;
    const amount = nominalVolumeNl(BigInt(this.transfer.confirmed_steps), this.definition.snapshot.calibrations.SYRINGE);
    const difference = adjustVolumeNl(contents.volume_nl, amount, -1);
    if (contents.source_id !== this.transfer.source_id || contents.batch_id !== this.transfer.batch_id
      || difference === null || BigInt(difference.numerator) !== 0n) return this.pause(PauseReason.PreconditionFailed);
    return null;
  }
  decide(): AddSourcePositionDecision {
    return this.decidePosition(validProgress);
  }
}
export function nextAddIntakeLift(input: AddSourceInput, definition?: ValidatedTaskDefinition): AddSourcePositionDecision {
  return AddIntakeLiftContext.create(input, definition).decide();
}
