import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { DropwiseProgressSchema } from "../../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { CleanProgress } from "../../../../contracts/src/action-subprogress.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { TransferLocationError } from "../../domain/transfer-location.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwiseDeliveredContext } from "../tasks/dropwise-delivered-context.js";
import { requireDropwiseIntake as check } from "../tasks/dropwise-intake-context.js";
import type { CleanPositionInput } from "./clean-position.js";
import { PositionMotionContext, positionDependencyVersions, TransferPositionDecisionKind, TransferPositionError } from "./position-motion.js";
import type { PositionMotionDecision, PositionStage } from "./position-motion.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

type Stage = CleanStage.Inspect | CleanStage.Lift | CleanStage.Waste | CleanStage.Lower;
export type DropwisePostCleanPositionParent = DropwiseDeliveredContext["parent"];
type Decision = PositionMotionDecision & Readonly<{ next_progress: DropwisePostCleanPositionParent }>;
const validDevice = createValidator(SimulationDeviceEntitySchema), validProgress = createValidator(DropwiseProgressSchema);
function isStage(stage: CleanStage): stage is Stage { return Object.hasOwn(handlers, stage); }
function requireSource(context: DropwiseDeliveredContext): void {
  const source = findUnique(context.definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active
    && entry.grid.x === context.action.source.x && entry.grid.y === context.action.source.y), captured = context.parent.dependency_versions.sources;
  check(source !== undefined && captured.length <= 1 && captured.every(entry => entry.source_id === source.source_id
    && entry.batch_id === source.batch_id && entry.source_version === source.version && entry.inventory_id === source.source_id));
}
export class DropwisePostCleanPositionContext {
  private constructor(private readonly delivered: DropwiseDeliveredContext, readonly device: SimulationDeviceEntity, readonly clean: CleanProgress, readonly stage: Stage) { Object.freeze(this); }
  get definition() { return this.delivered.definition; }
  get task() { return this.delivered.task; }
  get progress() { return this.delivered.parent; }
  get request() { return { kind: TransferLocationKind.Waste, waste_id: this.clean.waste_id } as const; }
  static create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DropwisePostCleanPositionContext {
    const context = DropwiseDeliveredContext.create(input.task, fixed), clean = context.parent.clean_progress, count = context.action.post_clean_count ?? 0;
    check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    check(clean !== null && clean.strategy === CleanStrategy.Post && clean.cycle_index === 0 && count > 0 && clean.cycle_count === count
      && clean.waste_id === context.definition.snapshot.actions.post_clean.waste_id && clean.deadline_at === null && clean.pending_unit_id === null && clean.node_id !== context.parent.node_id);
    check(isStage(clean.stage)); requireSource(context);
    return new DropwisePostCleanPositionContext(context, immutableCopy(input.device), clean, clean.stage);
  }
  dependencies(device = this.device) { return intakeDependencyVersions(device, this.progress.dependency_versions.sources); }
  preconditionFailure(): PauseReason.DeviceUnknown | PauseReason.PreconditionFailed | null {
    const contents = this.device.value.liquid_path.syringe_contents;
    if (contents.knowledge === PhysicalKnowledge.Unknown || this.device.value.unresolved_effects.length > 0) return PauseReason.DeviceUnknown;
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
