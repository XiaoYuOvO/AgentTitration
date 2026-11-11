import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { AddProgressSchema } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { AddTargetContext } from "./add-target-context.js";
import type { AddTargetInput, AddTargetPositionDecision } from "./add-target-context.js";
import { positionDependencyVersions, TransferPositionError } from "./position-motion.js";
import { nextTransferPosition } from "./transfer-position.js";

const validProgress = createValidator(AddProgressSchema);
export class AddDispenseLiftContext extends AddTargetContext {
  static override create(input: AddTargetInput, fixed?: ValidatedTaskDefinition): AddDispenseLiftContext {
    return AddDispenseLiftContext.captureStage(AddTargetContext.createDispenseLift(input, fixed), TransferStage.LiftAfter);
  }
  static createDone(input: AddTargetInput, fixed?: ValidatedTaskDefinition): AddDispenseLiftContext {
    return AddDispenseLiftContext.captureStage(AddTargetContext.createDispenseLift(input, fixed), TransferStage.Done);
  }
  private static captureStage(context: AddTargetContext, stage: TransferStage.LiftAfter | TransferStage.Done): AddDispenseLiftContext {
    if (context.transfer.stage !== stage) throw new TransferPositionError();
    return new AddDispenseLiftContext(context.definition, context.task, context.device, context.progress, context.transfer, context.target_tube);
  }
  override preconditionFailure(): AddTargetPositionDecision | null {
    const path = this.device.value.liquid_path, pump = this.device.value.resources.SYRINGE;
    if (path.knowledge === PhysicalKnowledge.Unknown || pump.position.knowledge === PhysicalKnowledge.Unknown
      || pump.stopped.knowledge === PhysicalKnowledge.Unknown || this.device.value.unresolved_effects.length > 0) return this.pause(PauseReason.DeviceUnknown);
    if (pump.resource_version === null) return this.pause(PauseReason.DeviceNotReady);
    if (!pump.stopped.value || !sameValue(this.progress.dependency_versions, this.dependencies())) return this.pause(PauseReason.PreconditionFailed);
    const contents = path.syringe_contents.value;
    if (contents.source_id !== this.transfer.source_id || contents.batch_id !== this.transfer.batch_id || BigInt(contents.volume_nl.numerator) !== 0n) return this.pause(PauseReason.PreconditionFailed);
    return null;
  }
  decide(): AddTargetPositionDecision {
    const failure = this.preconditionFailure(); if (failure !== null) return failure;
    let decision;
    try { decision = nextTransferPosition(this.definition, { device: this.device, progress: this.transfer,
      request: this.request, expected_dependencies: positionDependencyVersions(this.device) }); }
    catch (error) { if (error instanceof TransferPositionError) return this.pause(PauseReason.PreconditionFailed); throw error; }
    if (decision.kind === ActionDecisionKind.Pause) return this.pause(decision.reason);
    const checked = validProgress({ ...this.progress, node_index: this.progress.node_index + 1, dependency_versions: this.dependencies(), transfer_progress: decision.next_progress });
    if (!checked.valid || checked.value.completed) throw new TransferPositionError();
    return immutableCopy({ ...decision, dependency_versions: this.dependencies(), next_progress: checked.value });
  }
}
export function nextAddDispenseLift(input: AddTargetInput, definition?: ValidatedTaskDefinition): AddTargetPositionDecision {
  return AddDispenseLiftContext.create(input, definition).decide();
}
