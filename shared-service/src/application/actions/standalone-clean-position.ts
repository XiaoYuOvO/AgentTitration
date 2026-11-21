import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { CleanActionProgressSchema } from "../../../../contracts/src/action-progress.js";
import { CleanStage, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { TransferLocationError } from "../../domain/transfer-location.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { PositionMotionContext, positionDependencyVersions, TransferPositionDecisionKind, TransferPositionError } from "./position-motion.js";
import type { PositionMotionDecision, PositionStage } from "./position-motion.js";
import { StandaloneCleanContext, requireStandaloneClean as check } from "./standalone-clean-context.js";
import type { StandaloneCleanInput } from "./standalone-clean-context.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

type Stage = CleanStage.Inspect | CleanStage.Lift | CleanStage.Waste | CleanStage.Lower;
export type StandaloneCleanPositionDecision = PositionMotionDecision & Readonly<{ next_progress: StandaloneCleanContext["progress"] }>;
const validProgress = createValidator(CleanActionProgressSchema);
function isStage(stage: CleanStage): stage is Stage { return Object.hasOwn(handlers, stage); }
export class StandaloneCleanPositionContext {
  private constructor(private readonly base: StandaloneCleanContext, readonly stage: Stage) { Object.freeze(this); }
  get definition() { return this.base.definition; }
  get task() { return this.base.task; }
  get device() { return this.base.device; }
  get progress() { return this.base.progress; }
  get request() { return { kind: TransferLocationKind.Waste, waste_id: this.progress.waste_id } as const; }
  static create(input: StandaloneCleanInput, fixed?: ValidatedTaskDefinition): StandaloneCleanPositionContext {
    return this.fromParent(StandaloneCleanContext.create(input, fixed));
  }
  static fromParent(context: StandaloneCleanContext): StandaloneCleanPositionContext {
    const progress = context.progress;
    check(isStage(progress.stage) && progress.cycle_index === 0 && progress.deadline_at === null);
    return new StandaloneCleanPositionContext(context, progress.stage);
  }
  dependencies(device = this.device) { return intakeDependencyVersions(device, []); }
  pause(reason: PauseReason.DeviceNotReady | PauseReason.PreconditionFailed | PauseReason.DeviceUnknown): StandaloneCleanPositionDecision {
    const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
    return immutableCopy({ kind: ActionDecisionKind.Pause, next_progress: this.progress, ...state });
  }
  success(decision: Exclude<PositionMotionDecision, { kind: ActionDecisionKind.Pause }>, stage: CleanStage): StandaloneCleanPositionDecision {
    const dependencies = this.dependencies(), checked = validProgress({ ...this.progress, stage,
      node_index: this.progress.node_index + 1, dependency_versions: dependencies });
    check(checked.valid && !checked.value.completed);
    return immutableCopy({ ...decision, dependency_versions: dependencies, next_progress: checked.value });
  }
  decide(): StandaloneCleanPositionDecision {
    const contents = this.device.value.liquid_path.syringe_contents;
    if (contents.knowledge === StateCertainty.Unknown || this.device.value.unresolved_effects.length > 0) return this.pause(PauseReason.DeviceUnknown);
    if (BigInt(contents.value.volume_nl.numerator) > 0n || !sameValue(this.progress.dependency_versions, this.dependencies())) return this.pause(PauseReason.PreconditionFailed);
    return handlers[this.stage].next(this);
  }
}
abstract class StandalonePositionHandler { abstract next(context: StandaloneCleanPositionContext): StandaloneCleanPositionDecision; }
class InspectHandler extends StandalonePositionHandler {
  override next(context: StandaloneCleanPositionContext): StandaloneCleanPositionDecision {
    try { context.definition.resolvePosition(context.request); }
    catch (error) { if (error instanceof TransferLocationError) return context.pause(PauseReason.PreconditionFailed); throw error; }
    return context.success({ kind: TransferPositionDecisionKind.Advance, dependency_versions: positionDependencyVersions(context.device) }, CleanStage.Lift);
  }
}
abstract class MotionHandler extends StandalonePositionHandler {
  protected abstract readonly motion_stage: PositionStage;
  protected abstract readonly next_stage: CleanStage;
  override next(context: StandaloneCleanPositionContext): StandaloneCleanPositionDecision {
    let motion: PositionMotionContext;
    try { motion = PositionMotionContext.create(context.definition, { device: context.device, stage: this.motion_stage,
      request: context.request, expected_dependencies: positionDependencyVersions(context.device) }); }
    catch (error) { if (error instanceof TransferPositionError) return context.pause(PauseReason.PreconditionFailed); throw error; }
    const decision = motion.decide();
    return decision.kind === ActionDecisionKind.Pause ? context.pause(decision.reason) : context.success(decision, this.next_stage);
  }
}
class LiftHandler extends MotionHandler { protected override readonly motion_stage = TransferStage.Lift; protected override readonly next_stage = CleanStage.Waste; }
class WasteHandler extends MotionHandler { protected override readonly motion_stage = TransferStage.Move; protected override readonly next_stage = CleanStage.Lower; }
class LowerHandler extends MotionHandler { protected override readonly motion_stage = TransferStage.Lower; protected override readonly next_stage = CleanStage.IntakeValve; }
const handlers: Readonly<Record<Stage, StandalonePositionHandler>> = Object.freeze({
  [CleanStage.Inspect]: new InspectHandler(), [CleanStage.Lift]: new LiftHandler(), [CleanStage.Waste]: new WasteHandler(), [CleanStage.Lower]: new LowerHandler(),
});
export function nextStandaloneCleanPosition(input: StandaloneCleanInput, definition?: ValidatedTaskDefinition): StandaloneCleanPositionDecision {
  return StandaloneCleanPositionContext.create(input, definition).decide();
}
