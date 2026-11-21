import { TitrationProgressSchema, TitrationStage } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { wholeStepsIn } from "../../domain/intake-volume.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TitrationSourceContext } from "./titration-source-context.js";
import type { TitrationSourceInput, TitrationSourcePositionDecision } from "./titration-source-context.js";
import { TransferPositionError } from "./position-motion.js";

const validProgress = createValidator(TitrationProgressSchema);
export class TitrationIntakeLiftContext extends TitrationSourceContext {
  static override create(input: TitrationSourceInput, fixed?: ValidatedTaskDefinition): TitrationIntakeLiftContext {
    return TitrationIntakeLiftContext.fromParent(TitrationSourceContext.createIntakeLift(input, fixed), TransferStage.PostLift);
  }
  static createDone(input: TitrationSourceInput, fixed?: ValidatedTaskDefinition): TitrationIntakeLiftContext {
    return TitrationIntakeLiftContext.fromParent(TitrationSourceContext.createIntakeLift(input, fixed), TransferStage.Done);
  }
  static fromParent(context: TitrationSourceContext, stage: TransferStage.PostLift | TransferStage.Done = TransferStage.PostLift): TitrationIntakeLiftContext {
    if (context.transfer.stage !== stage) throw new TransferPositionError();
    return new TitrationIntakeLiftContext(context.definition, context.task, context.device, context.progress, context.transfer, context.depth_z);
  }
  override preconditionFailure(): TitrationSourcePositionDecision | null {
    const device = this.checkPostLiftDevice();
    if (device.failure !== null) return device.failure;
    const { contents } = device;
    const calibration = this.definition.snapshot.calibrations.SYRINGE;
    const difference = adjustVolumeNl(contents.volume_nl, nominalVolumeNl(BigInt(this.transfer.confirmed_steps), calibration), -1);
    if (contents.source_id !== this.transfer.source_id || contents.batch_id !== this.transfer.batch_id || difference === null
      || (this.progress.stage !== TitrationStage.Refill && wholeStepsIn(difference, nominalVolumeNl(1n, calibration)) !== 0n)
      || BigInt(contents.volume_nl.numerator) > BigInt(this.definition.snapshot.actions.syringe_capacity_nl) * BigInt(contents.volume_nl.denominator)) return this.pause(PauseReason.PreconditionFailed);
    return null;
  }
  decide(): TitrationSourcePositionDecision {
    return this.decidePosition(validProgress);
  }
}
export function nextTitrationIntakeLift(input: TitrationSourceInput, definition?: ValidatedTaskDefinition): TitrationSourcePositionDecision {
  return TitrationIntakeLiftContext.create(input, definition).decide();
}
