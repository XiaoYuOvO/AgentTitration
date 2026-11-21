import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { AddProgressSchema } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { AddTargetContext } from "./add-target-context.js";
import type { AddTargetInput, AddTargetPositionDecision } from "./add-target-context.js";
import { TransferPositionError } from "./position-motion.js";
import { nextTransferPosition } from "./transfer-position.js";

export type { AddTargetParent, AddTargetPositionDecision } from "./add-target-context.js";
export type AddTargetPositionInput = AddTargetInput;
const validProgress = createValidator(AddProgressSchema);
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
export class AddTargetPositionContext extends AddTargetContext {
  static override create(input: AddTargetPositionInput, fixed?: ValidatedTaskDefinition): AddTargetPositionContext {
    return this.fromParent(AddTargetContext.create(input, fixed));
  }
  static fromParent(context: AddTargetContext): AddTargetPositionContext {
    check([TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(context.transfer.stage));
    return new AddTargetPositionContext(context.definition, context.task, context.device, context.progress, context.transfer, context.target_tube);
  }
  decide(): AddTargetPositionDecision {
    const failure = this.preconditionFailure(); if (failure !== null) return failure;
    let decision;
    try { decision = nextTransferPosition(this.definition, { device: this.device, progress: this.transfer, request: this.request, expected_dependencies: null }); }
    catch (error) { if (error instanceof TransferPositionError) return this.pause(PauseReason.PreconditionFailed); throw error; }
    if (decision.kind === ActionDecisionKind.Pause) return this.pause(decision.reason);
    const checked = validProgress({ ...this.progress, node_index: this.progress.node_index + 1, dependency_versions: this.dependencies(), transfer_progress: decision.next_progress });
    check(checked.valid && !checked.value.completed); return immutableCopy({ ...decision, dependency_versions: this.dependencies(), next_progress: checked.value });
  }
}
export function nextAddTargetPosition(input: AddTargetPositionInput, fixed?: ValidatedTaskDefinition): AddTargetPositionDecision {
  return AddTargetPositionContext.create(input, fixed).decide();
}
