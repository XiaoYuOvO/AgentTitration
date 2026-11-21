import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { DropwiseProgressSchema } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwiseSourceContext } from "./dropwise-source-context.js";
import type { DropwiseSourceInput, DropwiseSourcePositionDecision } from "./dropwise-source-context.js";
import { TransferPositionError } from "./position-motion.js";
import { nextTransferPosition } from "./transfer-position.js";

const validProgress = createValidator(DropwiseProgressSchema);
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
export class DropwiseSourcePositionContext extends DropwiseSourceContext {
  static override create(input: DropwiseSourceInput, fixed?: ValidatedTaskDefinition): DropwiseSourcePositionContext {
    return this.fromParent(DropwiseSourceContext.create(input, fixed));
  }
  static fromParent(context: DropwiseSourceContext): DropwiseSourcePositionContext {
    check([TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(context.transfer.stage));
    return new DropwiseSourcePositionContext(context.definition, context.task, context.device, context.progress, context.transfer, context.depth_z);
  }
  decide(): DropwiseSourcePositionDecision {
    const failure = this.preconditionFailure(); if (failure !== null) return failure;
    let decision;
    try { decision = nextTransferPosition(this.definition, { device: this.device, progress: this.transfer, request: this.request, expected_dependencies: null }); }
    catch (error) { if (error instanceof TransferPositionError) return this.pause(PauseReason.PreconditionFailed); throw error; }
    if (decision.kind === ActionDecisionKind.Pause) return this.pause(decision.reason);
    const checked = validProgress({ ...this.progress, node_index: this.progress.node_index + 1, dependency_versions: this.dependencies(), transfer_progress: decision.next_progress });
    check(checked.valid && !checked.value.completed); return immutableCopy({ ...decision, dependency_versions: this.dependencies(), next_progress: checked.value });
  }
}
export function nextDropwiseSourcePosition(input: DropwiseSourceInput, definition?: ValidatedTaskDefinition): DropwiseSourcePositionDecision {
  return DropwiseSourcePositionContext.create(input, definition).decide();
}
