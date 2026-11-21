import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { AddProgressSchema } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { AddSourceContext } from "./add-source-context.js";
import type { AddSourceInput, AddSourcePositionDecision } from "./add-source-context.js";
import { TransferPositionError } from "./position-motion.js";
import { nextTransferPosition } from "./transfer-position.js";

export type { AddSourceParent, AddSourcePositionDecision } from "./add-source-context.js";
const validProgress = createValidator(AddProgressSchema);
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
export class AddSourcePositionContext extends AddSourceContext {
  static override create(input: AddSourceInput, fixed?: ValidatedTaskDefinition): AddSourcePositionContext {
    return this.fromParent(AddSourceContext.create(input, fixed));
  }
  static fromParent(context: AddSourceContext): AddSourcePositionContext {
    check([TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(context.transfer.stage));
    return new AddSourcePositionContext(context.definition, context.task, context.device, context.progress, context.transfer, context.depth_z);
  }
  decide(): AddSourcePositionDecision {
    const failure = this.preconditionFailure(); if (failure !== null) return failure;
    let decision;
    try { decision = nextTransferPosition(this.definition, { device: this.device, progress: this.transfer, request: this.request, expected_dependencies: null }); }
    catch (error) { if (error instanceof TransferPositionError) return this.pause(PauseReason.PreconditionFailed); throw error; }
    if (decision.kind === ActionDecisionKind.Pause) return this.pause(decision.reason);
    const checked = validProgress({ ...this.progress, node_index: this.progress.node_index + 1, dependency_versions: this.dependencies(), transfer_progress: decision.next_progress });
    check(checked.valid && !checked.value.completed); return immutableCopy({ ...decision, dependency_versions: this.dependencies(), next_progress: checked.value });
  }
}
export function nextAddSourcePosition(input: AddSourceInput, definition?: ValidatedTaskDefinition): AddSourcePositionDecision {
  return AddSourcePositionContext.create(input, definition).decide();
}
