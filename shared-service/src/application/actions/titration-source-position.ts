import { TransferStage, type TransferProgress, type DependencyVersions } from "../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TitrationSourceContext } from "./titration-source-context.js";
import type { TitrationSourceInput, TitrationSourcePositionDecision } from "./titration-source-context.js";
import { TransferPositionError } from "./position-motion.js";
import { refillSourceStage } from "./titration-refill-source-state.js";

function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
export class TitrationSourcePositionContext extends TitrationSourceContext {
  static override create(input: TitrationSourceInput, fixed?: ValidatedTaskDefinition): TitrationSourcePositionContext {
    return this.fromParent(TitrationSourceContext.create(input, fixed));
  }
  static fromParent(context: TitrationSourceContext): TitrationSourcePositionContext {
    check([TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(context.transfer.stage));
    return new TitrationSourcePositionContext(context.definition, context.task, context.device, context.progress, context.transfer, context.depth_z);
  }
  protected override advancePosition(transfer: TransferProgress, dependencies: DependencyVersions) {
    return { ...super.advancePosition(transfer, dependencies), refill_stage: refillSourceStage(this.progress, transfer.stage) };
  }
  decide(): TitrationSourcePositionDecision {
    return this.decidePosition();
  }
}
export function nextTitrationSourcePosition(input: TitrationSourceInput, definition?: ValidatedTaskDefinition): TitrationSourcePositionDecision {
  return TitrationSourcePositionContext.create(input, definition).decide();
}
