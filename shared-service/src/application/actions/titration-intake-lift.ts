import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { TitrationProgressSchema, TitrationStage } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { wholeStepsIn } from "../../domain/intake-volume.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TitrationSourceContext } from "./titration-source-context.js";
import type { TitrationSourceInput, TitrationSourcePositionDecision } from "./titration-source-context.js";
import { positionDependencyVersions, TransferPositionError } from "./position-motion.js";
import { nextTransferPosition } from "./transfer-position.js";

const validProgress = createValidator(TitrationProgressSchema);
export class TitrationIntakeLiftContext extends TitrationSourceContext {
  static override create(input: TitrationSourceInput, fixed?: ValidatedTaskDefinition): TitrationIntakeLiftContext {
    return TitrationIntakeLiftContext.captureStage(TitrationSourceContext.createIntakeLift(input, fixed), TransferStage.LiftAfter);
  }
  static createDone(input: TitrationSourceInput, fixed?: ValidatedTaskDefinition): TitrationIntakeLiftContext {
    return TitrationIntakeLiftContext.captureStage(TitrationSourceContext.createIntakeLift(input, fixed), TransferStage.Done);
  }
  private static captureStage(context: TitrationSourceContext, stage: TransferStage.LiftAfter | TransferStage.Done): TitrationIntakeLiftContext {
    if (context.transfer.stage !== stage) throw new TransferPositionError();
    return new TitrationIntakeLiftContext(context.definition, context.task, context.device, context.progress, context.transfer, context.depth_z);
  }
  override preconditionFailure(): TitrationSourcePositionDecision | null {
    const path = this.device.value.liquid_path, pump = this.device.value.resources.SYRINGE;
    if (path.knowledge === PhysicalKnowledge.Unknown || pump.position.knowledge === PhysicalKnowledge.Unknown
      || pump.stopped.knowledge === PhysicalKnowledge.Unknown || this.device.value.unresolved_effects.length > 0) return this.pause(PauseReason.DeviceUnknown);
    if (pump.resource_version === null) return this.pause(PauseReason.DeviceNotReady);
    if (!pump.stopped.value || !sameValue(this.progress.dependency_versions, this.dependencies())) return this.pause(PauseReason.PreconditionFailed);
    const contents = path.syringe_contents.value, calibration = this.definition.snapshot.calibrations.SYRINGE;
    const difference = adjustVolumeNl(contents.volume_nl, nominalVolumeNl(BigInt(this.transfer.confirmed_steps), calibration), -1);
    if (contents.source_id !== this.transfer.source_id || contents.batch_id !== this.transfer.batch_id || difference === null
      || (this.progress.stage !== TitrationStage.Refill && wholeStepsIn(difference, nominalVolumeNl(1n, calibration)) !== 0n)
      || BigInt(contents.volume_nl.numerator) > BigInt(this.definition.snapshot.actions.syringe_capacity_nl) * BigInt(contents.volume_nl.denominator)) return this.pause(PauseReason.PreconditionFailed);
    return null;
  }
  decide(): TitrationSourcePositionDecision {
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
export function nextTitrationIntakeLift(input: TitrationSourceInput, definition?: ValidatedTaskDefinition): TitrationSourcePositionDecision {
  return TitrationIntakeLiftContext.create(input, definition).decide();
}
