import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { DropwiseProgressSchema } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwiseTargetContext } from "./dropwise-target-context.js";
import type { DropwiseTargetInput, DropwiseTargetPositionDecision } from "./dropwise-target-context.js";
import { TransferPositionError } from "./position-motion.js";
import { nextTransferPosition } from "./transfer-position.js";

const validProgress = createValidator(DropwiseProgressSchema);
export class DropwiseTargetPositionContext extends DropwiseTargetContext {
  static override create(input: DropwiseTargetInput, fixed?: ValidatedTaskDefinition): DropwiseTargetPositionContext {
    return this.fromParent(DropwiseTargetContext.create(input, fixed));
  }
  static fromParent(context: DropwiseTargetContext): DropwiseTargetPositionContext {
    if (![TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(context.transfer.stage)) throw new TransferPositionError();
    return new DropwiseTargetPositionContext(context.definition, context.task, context.device, context.progress, context.transfer, context.target_tube);
  }
  decide(): DropwiseTargetPositionDecision {
    const failure = this.preconditionFailure(); if (failure !== null) return failure;
    let decision;
    try { decision = nextTransferPosition(this.definition, { device: this.device, progress: this.transfer, request: this.request, expected_dependencies: null }); }
    catch (error) { if (error instanceof TransferPositionError) return this.pause(PauseReason.PreconditionFailed); throw error; }
    if (decision.kind === ActionDecisionKind.Pause) return this.pause(decision.reason);
    const checked = validProgress({ ...this.progress, node_index: this.progress.node_index + 1, dependency_versions: this.dependencies(), transfer_progress: decision.next_progress });
    if (!checked.valid || checked.value.completed) throw new TransferPositionError();
    return immutableCopy({ ...decision, dependency_versions: this.dependencies(), next_progress: checked.value });
  }
}
export function nextDropwiseTargetPosition(input: DropwiseTargetInput, fixed?: ValidatedTaskDefinition): DropwiseTargetPositionDecision {
  return DropwiseTargetPositionContext.create(input, fixed).decide();
}
