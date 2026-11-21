import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { TitrationProgressSchema } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TitrationSourceContext } from "./titration-source-context.js";
import type { TitrationSourceInput, TitrationSourcePositionDecision } from "./titration-source-context.js";
import { TransferPositionError } from "./position-motion.js";
import { nextTransferPosition } from "./transfer-position.js";
import { refillSourceStage } from "./titration-refill-source-state.js";

const validProgress = createValidator(TitrationProgressSchema);
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
export class TitrationSourcePositionContext extends TitrationSourceContext {
  static override create(input: TitrationSourceInput, fixed?: ValidatedTaskDefinition): TitrationSourcePositionContext {
    return this.fromParent(TitrationSourceContext.create(input, fixed));
  }
  static fromParent(context: TitrationSourceContext): TitrationSourcePositionContext {
    check([TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(context.transfer.stage));
    return new TitrationSourcePositionContext(context.definition, context.task, context.device, context.progress, context.transfer, context.depth_z);
  }
  decide(): TitrationSourcePositionDecision {
    const failure = this.preconditionFailure(); if (failure !== null) return failure;
    let decision;
    try { decision = nextTransferPosition(this.definition, { device: this.device, progress: this.transfer, request: this.request, expected_dependencies: null }); }
    catch (error) { if (error instanceof TransferPositionError) return this.pause(PauseReason.PreconditionFailed); throw error; }
    if (decision.kind === ActionDecisionKind.Pause) return this.pause(decision.reason);
    const checked = validProgress({ ...this.progress, node_index: this.progress.node_index + 1, dependency_versions: this.dependencies(),
      refill_stage: refillSourceStage(this.progress, decision.next_progress.stage), transfer_progress: decision.next_progress });
    check(checked.valid && !checked.value.completed); return immutableCopy({ ...decision, dependency_versions: this.dependencies(), next_progress: checked.value });
  }
}
export function nextTitrationSourcePosition(input: TitrationSourceInput, definition?: ValidatedTaskDefinition): TitrationSourcePositionDecision {
  return TitrationSourcePositionContext.create(input, definition).decide();
}
