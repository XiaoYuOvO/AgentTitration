import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { AddProgressSchema } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { AddSourceContext } from "./add-source-context.js";
import type { AddSourceInput, AddSourcePositionDecision } from "./add-source-context.js";
import { positionDependencyVersions, TransferPositionError } from "./position-motion.js";
import { nextTransferPosition } from "./transfer-position.js";

const validProgress = createValidator(AddProgressSchema);
export class AddIntakeLiftContext extends AddSourceContext {
  static override create(input: AddSourceInput, fixed?: ValidatedTaskDefinition): AddIntakeLiftContext {
    const context = AddSourceContext.createIntakeLift(input, fixed);
    return AddIntakeLiftContext.captureStage(context, TransferStage.LiftAfter);
  }
  static createDone(input: AddSourceInput, fixed?: ValidatedTaskDefinition): AddIntakeLiftContext {
    return AddIntakeLiftContext.captureStage(AddSourceContext.createIntakeLift(input, fixed), TransferStage.Done);
  }
  private static captureStage(context: AddSourceContext, stage: TransferStage.LiftAfter | TransferStage.Done): AddIntakeLiftContext {
    if (context.transfer.stage !== stage) throw new TransferPositionError();
    return new AddIntakeLiftContext(context.definition, context.task, context.device, context.progress, context.transfer, context.depth_z);
  }
  override preconditionFailure(): AddSourcePositionDecision | null {
    const path = this.device.value.liquid_path, pump = this.device.value.resources.SYRINGE;
    if (path.knowledge === PhysicalKnowledge.Unknown || pump.position.knowledge === PhysicalKnowledge.Unknown
      || pump.stopped.knowledge === PhysicalKnowledge.Unknown || this.device.value.unresolved_effects.length > 0) return this.pause(PauseReason.DeviceUnknown);
    if (pump.resource_version === null) return this.pause(PauseReason.DeviceNotReady);
    if (!pump.stopped.value || !sameValue(this.progress.dependency_versions, this.dependencies())) return this.pause(PauseReason.PreconditionFailed);
    const contents = path.syringe_contents.value, amount = nominalVolumeNl(BigInt(this.transfer.confirmed_steps), this.definition.snapshot.calibrations.SYRINGE);
    const difference = adjustVolumeNl(contents.volume_nl, amount, -1);
    if (contents.source_id !== this.transfer.source_id || contents.batch_id !== this.transfer.batch_id
      || difference === null || BigInt(difference.numerator) !== 0n) return this.pause(PauseReason.PreconditionFailed);
    return null;
  }
  decide(): AddSourcePositionDecision {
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
export function nextAddIntakeLift(input: AddSourceInput, definition?: ValidatedTaskDefinition): AddSourcePositionDecision {
  return AddIntakeLiftContext.create(input, definition).decide();
}
