import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { TitrationProgressSchema } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TitrationTargetContext } from "./titration-target-context.js";
import type { TitrationTargetInput, TitrationTargetPositionDecision } from "./titration-target-context.js";
import { TransferPositionError } from "./position-motion.js";
import { nextTransferPosition } from "./transfer-position.js";
import { refillTargetStage } from "./titration-refill-target-state.js";

const validProgress = createValidator(TitrationProgressSchema);
export class TitrationTargetPositionContext extends TitrationTargetContext {
  static override create(input: TitrationTargetInput, fixed?: ValidatedTaskDefinition): TitrationTargetPositionContext {
    return this.fromParent(TitrationTargetContext.create(input, fixed));
  }
  static fromParent(context: TitrationTargetContext): TitrationTargetPositionContext {
    if (![TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(context.transfer.stage)) throw new TransferPositionError();
    return new TitrationTargetPositionContext(context.definition, context.task, context.device, context.progress, context.transfer, context.target_tube);
  }
  decide(): TitrationTargetPositionDecision {
    const failure = this.preconditionFailure(); if (failure !== null) return failure;
    let decision;
    try { decision = nextTransferPosition(this.definition, { device: this.device, progress: this.transfer, request: this.request, expected_dependencies: null }); }
    catch (error) { if (error instanceof TransferPositionError) return this.pause(PauseReason.PreconditionFailed); throw error; }
    if (decision.kind === ActionDecisionKind.Pause) return this.pause(decision.reason);
    const checked = validProgress({ ...this.progress, node_index: this.progress.node_index + 1, dependency_versions: this.dependencies(),
      refill_stage: refillTargetStage(this.progress, decision.next_progress.stage), transfer_progress: decision.next_progress });
    if (!checked.valid || checked.value.completed) throw new TransferPositionError();
    return immutableCopy({ ...decision, dependency_versions: this.dependencies(), next_progress: checked.value });
  }
}
export function nextTitrationTargetPosition(input: TitrationTargetInput, fixed?: ValidatedTaskDefinition): TitrationTargetPositionDecision {
  return TitrationTargetPositionContext.create(input, fixed).decide();
}
