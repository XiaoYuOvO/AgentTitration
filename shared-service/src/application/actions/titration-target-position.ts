import { TransferStage, type TransferProgress, type DependencyVersions } from "../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TitrationTargetContext } from "./titration-target-context.js";
import type { TitrationTargetInput, TitrationTargetPositionDecision } from "./titration-target-context.js";
import { TransferPositionError } from "./position-motion.js";
import { refillTargetStage } from "./titration-refill-target-state.js";

export class TitrationTargetPositionContext extends TitrationTargetContext {
  static override create(input: TitrationTargetInput, fixed?: ValidatedTaskDefinition): TitrationTargetPositionContext {
    return this.fromParent(TitrationTargetContext.create(input, fixed));
  }
  static fromParent(context: TitrationTargetContext): TitrationTargetPositionContext {
    if (![TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(context.transfer.stage)) throw new TransferPositionError();
    return new TitrationTargetPositionContext(context.definition, context.task, context.device, context.progress, context.transfer, context.target_tube);
  }
  protected override advancePosition(transfer: TransferProgress, dependencies: DependencyVersions) {
    return { ...super.advancePosition(transfer, dependencies), refill_stage: refillTargetStage(this.progress, transfer.stage) };
  }
  decide(): TitrationTargetPositionDecision {
    return this.decidePosition();
  }
}
export function nextTitrationTargetPosition(input: TitrationTargetInput, fixed?: ValidatedTaskDefinition): TitrationTargetPositionDecision {
  return TitrationTargetPositionContext.create(input, fixed).decide();
}
