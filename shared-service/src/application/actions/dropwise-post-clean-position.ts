import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { DropwiseProgressSchema } from "../../../../contracts/src/action-progress.js";
import { CleanStage, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { TransferLocationError } from "../../domain/transfer-location.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwisePostCleanContext } from "./dropwise-post-clean-context.js";
import { requireDropwiseIntake as check } from "../tasks/transfer/dropwise-intake-context.js";
import type { CleanPositionInput } from "./clean-position.js";
import { PositionMotionContext, positionDependencyVersions, TransferPositionDecisionKind, TransferPositionError } from "./position-motion.js";
import type { PositionMotionDecision, PositionStage } from "./position-motion.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

type Stage = CleanStage.Inspect | CleanStage.Lift | CleanStage.Waste | CleanStage.Lower;
export type DropwisePostCleanPositionParent = DropwisePostCleanContext["progress"];
type Decision = PositionMotionDecision & Readonly<{ next_progress: DropwisePostCleanPositionParent }>;
const validProgress = createValidator(DropwiseProgressSchema);
function isStage(stage: CleanStage): stage is Stage { return Object.hasOwn(handlers, stage); }
export class DropwisePostCleanPositionContext {
  private constructor(private readonly current: Pick<DropwisePostCleanContext, "definition" | "task" | "device" | "progress" | "clean">, readonly stage: Stage) { Object.freeze(this); }
  get definition() { return this.current.definition; }
  get task() { return this.current.task; }
  get device() { return this.current.device; }
  get progress() { return this.current.progress; }
  get clean() { return this.current.clean; }
  get request() { return { kind: TransferLocationKind.Waste, waste_id: this.clean.waste_id } as const; }
  static create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DropwisePostCleanPositionContext {
    return this.fromParent(DropwisePostCleanContext.create(input, fixed));
  }
  static fromParent(context: Pick<DropwisePostCleanContext, "definition" | "task" | "device" | "progress" | "clean">): DropwisePostCleanPositionContext {
    check(isStage(context.clean.stage));
    return new DropwisePostCleanPositionContext(context, context.clean.stage);
  }
  dependencies(device = this.device) { return intakeDependencyVersions(device, this.progress.dependency_versions.sources); }
  preconditionFailure(): PauseReason.DeviceUnknown | PauseReason.PreconditionFailed | null {
    const contents = this.device.value.liquid_path.syringe_contents;
    if (contents.knowledge === StateCertainty.Unknown || this.device.value.unresolved_effects.length > 0) return PauseReason.DeviceUnknown;
    return BigInt(contents.value.volume_nl.numerator) > 0n || !sameValue(this.progress.dependency_versions, this.dependencies()) ? PauseReason.PreconditionFailed : null;
  }
  pause(reason: PauseReason.DeviceNotReady | PauseReason.PreconditionFailed | PauseReason.DeviceUnknown): Decision {
    const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
    return immutableCopy({ kind: ActionDecisionKind.Pause, next_progress: this.progress, ...state });
  }
  success(decision: Exclude<PositionMotionDecision, { kind: ActionDecisionKind.Pause }>, stage: CleanStage): Decision {
    const dependencies = this.dependencies(), checked = validProgress({ ...this.progress, node_index: this.progress.node_index + 1,
      dependency_versions: dependencies, clean_progress: { ...this.clean, stage } });
    check(checked.valid && !checked.value.completed);
    return immutableCopy({ ...decision, dependency_versions: dependencies, next_progress: checked.value });
  }
  decide(): Decision { const reason = this.preconditionFailure(); return reason === null ? handlers[this.stage].next(this) : this.pause(reason); }
}
abstract class Handler { abstract next(context: DropwisePostCleanPositionContext): Decision; }
class InspectHandler extends Handler {
  override next(context: DropwisePostCleanPositionContext): Decision {
    try { context.definition.resolvePosition(context.request); }
    catch (error) { if (error instanceof TransferLocationError) return context.pause(PauseReason.PreconditionFailed); throw error; }
    return context.success({ kind: TransferPositionDecisionKind.Advance, dependency_versions: positionDependencyVersions(context.device) }, CleanStage.Lift);
  }
}
abstract class MotionHandler extends Handler {
  protected abstract readonly motion_stage: PositionStage;
  protected abstract readonly next_stage: CleanStage;
  override next(context: DropwisePostCleanPositionContext): Decision {
    let motion: PositionMotionContext;
    try { motion = PositionMotionContext.create(context.definition, { device: context.device, stage: this.motion_stage,
      request: context.request, expected_dependencies: positionDependencyVersions(context.device) }); }
    catch (error) { if (error instanceof TransferPositionError) return context.pause(PauseReason.PreconditionFailed); throw error; }
    const decision = motion.decide(); return decision.kind === ActionDecisionKind.Pause ? context.pause(decision.reason) : context.success(decision, this.next_stage);
  }
}
class LiftHandler extends MotionHandler { protected override readonly motion_stage = TransferStage.Lift; protected override readonly next_stage = CleanStage.Waste; }
class WasteHandler extends MotionHandler { protected override readonly motion_stage = TransferStage.Move; protected override readonly next_stage = CleanStage.Lower; }
class LowerHandler extends MotionHandler { protected override readonly motion_stage = TransferStage.Lower; protected override readonly next_stage = CleanStage.IntakeValve; }
const handlers: Readonly<Record<Stage, Handler>> = Object.freeze({
  [CleanStage.Inspect]: new InspectHandler(), [CleanStage.Lift]: new LiftHandler(), [CleanStage.Waste]: new WasteHandler(), [CleanStage.Lower]: new LowerHandler(),
});
