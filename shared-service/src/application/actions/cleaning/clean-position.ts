import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import { AddProgressSchema, AddStage, WaterProgressSchema, WaterStage } from "../../../../../contracts/src/action-progress.js";
import type { AddProgress, WaterProgress } from "../../../../../contracts/src/action-progress.js";
import { CleanStage, TransferLocationKind, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { CleanProgress, DependencyVersions } from "../../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { PauseReason } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { AddPreCleanContext, requirePreClean as check, type NestedCleanProgress } from "./pre-clean-context.js";
import type { ActionContext } from "../core/index.js";
import { decideCleanMotion } from "./clean-position-motion.js";
import {
  positionDependencyVersions, TransferPositionDecisionKind, type PositionMotionDecision, type PositionStage,
  intakeDependencyVersions, parallelPumpDependencyVersions,
} from "../transfer/index.js";

export type CleanPositionDecision = PositionMotionDecision & Readonly<{ next_progress: AddProgress | WaterProgress }>;
export type CleanPositionInput = Pick<ActionContext, "task" | "device">;
type Stage = CleanStage.Inspect | CleanStage.Lift | CleanStage.Waste | CleanStage.Lower | CleanStage.PostLift | CleanStage.Done;
const validate = { [ActionType.Add]: createValidator(AddProgressSchema), [ActionType.Water]: createValidator(WaterProgressSchema) };
function isStage(stage: CleanStage): stage is Stage { return Object.hasOwn(handlers, stage); }
export class AddCleanPositionContext {
  protected constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly progress: NestedCleanProgress, readonly clean: CleanProgress, readonly stage: Stage) { Object.freeze(this); }
  static create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): AddCleanPositionContext {
    return this.fromParent(AddPreCleanContext.create(input, fixed));
  }
  static fromParent(context: AddPreCleanContext): AddCleanPositionContext {
    check(isStage(context.clean.stage));
    check(context.clean.cycle_index === 0 || context.clean.stage === CleanStage.PostLift || context.clean.stage === CleanStage.Done);
    return new AddCleanPositionContext(context.definition, context.task, context.device, context.progress, context.clean, context.clean.stage);
  }
  get request() { return { kind: TransferLocationKind.Waste, waste_id: this.clean.waste_id } as const; }
  get canPostLift(): boolean { return this.clean.cycle_index + 1 === this.clean.cycle_count; }
  dependencies(device: SimulationDeviceEntity = this.device): DependencyVersions { return handlers[this.stage].dependencies(this, device); }
  pause(reason: PauseReason.DeviceNotReady | PauseReason.PreconditionFailed | PauseReason.DeviceUnknown): CleanPositionDecision {
    const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
    return immutableCopy({ kind: ActionDecisionKind.Pause, next_progress: this.progress, ...state });
  }
  success(decision: Exclude<PositionMotionDecision, { kind: ActionDecisionKind.Pause }>, stage: CleanStage): CleanPositionDecision {
    const dependencies = this.dependencies(), checked = validate[this.progress.action]({ ...this.progress, node_index: this.progress.node_index + 1,
      dependency_versions: dependencies, clean_progress: { ...this.clean, stage } });
    check(checked.valid); return immutableCopy({ ...decision, dependency_versions: dependencies, next_progress: checked.value });
  }
  decide(): CleanPositionDecision {
    const contents = this.device.value.liquid_path.syringe_contents;
    if (contents.knowledge === StateCertainty.Unknown || this.device.value.unresolved_effects.length > 0 || handlers[this.stage].unknown(this)) return this.pause(PauseReason.DeviceUnknown);
    if (BigInt(contents.value.volume_nl.numerator) > 0n || !sameValue(this.progress.dependency_versions, this.dependencies())) return this.pause(PauseReason.PreconditionFailed);
    return handlers[this.stage].next(this);
  }
}
abstract class CleanPositionHandler {
  dependencies(_context: AddCleanPositionContext, device: SimulationDeviceEntity): DependencyVersions { return intakeDependencyVersions(device, []); }
  unknown(_context: AddCleanPositionContext): boolean { return false; }
  abstract next(context: AddCleanPositionContext): CleanPositionDecision;
}
class InspectHandler extends CleanPositionHandler {
  override next(context: AddCleanPositionContext): CleanPositionDecision {
    try { context.definition.resolvePosition(context.request); }
    catch (error) { if (error instanceof TransferLocationError) return context.pause(PauseReason.PreconditionFailed); throw error; }
    return context.success({ kind: TransferPositionDecisionKind.Advance, dependency_versions: positionDependencyVersions(context.device) }, CleanStage.Lift);
  }
}
abstract class MotionHandler extends CleanPositionHandler {
  protected abstract readonly motion_stage: PositionStage;
  protected abstract readonly next_stage: CleanStage;
  override next(context: AddCleanPositionContext): CleanPositionDecision {
    const decision = decideCleanMotion(context, this.motion_stage, context.request);
    return decision.kind === ActionDecisionKind.Pause ? context.pause(decision.reason) : context.success(decision, this.next_stage);
  }
}
class LiftHandler extends MotionHandler { protected override readonly motion_stage = TransferStage.Lift; protected override readonly next_stage = CleanStage.Waste; }
class WasteHandler extends MotionHandler { protected override readonly motion_stage = TransferStage.Move; protected override readonly next_stage = CleanStage.Lower; }
class LowerHandler extends MotionHandler { protected override readonly motion_stage = TransferStage.Lower; protected override readonly next_stage = CleanStage.IntakeValve; }
export function cleanLiftSourcesMatch(context: Pick<AddCleanPositionContext, "definition"> & Readonly<{ progress: Readonly<{ dependency_versions: DependencyVersions }> }>, syringeOnly = context.definition.attachedSyringeOnly): boolean {
  const snapshot = context.definition.snapshot, ids = new Set(syringeOnly ? [snapshot.bindings.syringe_clean] : [snapshot.bindings.syringe_clean, snapshot.bindings.water_pump]), captured = context.progress.dependency_versions.sources;
  return captured.length === ids.size && [...ids].every(id => {
    const source = findUnique(snapshot.sources, value => value.source_id === id), dependency = findUnique(captured, value => value.source_id === id);
    return source !== undefined && source.active && dependency !== undefined && dependency.source_version === source.version
      && dependency.batch_id === source.batch_id && dependency.inventory_id === id;
  });
}
function cleanPumps(context: AddCleanPositionContext) {
  const { SYRINGE, WATER } = context.device.value.resources;
  return context.definition.attachedSyringeOnly ? [SYRINGE] : [SYRINGE, WATER];
}
class PostLiftHandler extends MotionHandler {
  protected override readonly motion_stage = TransferStage.PostLift;
  protected override readonly next_stage = CleanStage.Done;
  override dependencies(context: AddCleanPositionContext, device: SimulationDeviceEntity): DependencyVersions {
    return (context.definition.attachedSyringeOnly ? intakeDependencyVersions : parallelPumpDependencyVersions)(device, context.progress.dependency_versions.sources);
  }
  override unknown(context: AddCleanPositionContext): boolean {
    return cleanPumps(context).some(pump => pump.resource_version === null || pump.position.knowledge === StateCertainty.Unknown || pump.stopped.knowledge === StateCertainty.Unknown);
  }
  override next(context: AddCleanPositionContext): CleanPositionDecision {
    if (!context.canPostLift || context.clean.deadline_at !== null || !cleanLiftSourcesMatch(context)
      || cleanPumps(context).some(pump => pump.stopped.value !== true)) return context.pause(PauseReason.PreconditionFailed);
    return super.next(context);
  }
}
class DoneHandler extends CleanPositionHandler {
  override dependencies(context: AddCleanPositionContext, device: SimulationDeviceEntity): DependencyVersions {
    return (context.definition.attachedSyringeOnly ? intakeDependencyVersions : parallelPumpDependencyVersions)(device, context.progress.dependency_versions.sources);
  }
  override unknown(context: AddCleanPositionContext): boolean {
    const z = context.device.value.resources.Z;
    return cleanPumps(context).some(pump => pump.resource_version === null || pump.position.knowledge === StateCertainty.Unknown || pump.stopped.knowledge === StateCertainty.Unknown)
      || z.position.knowledge === StateCertainty.Unknown || z.stopped.knowledge === StateCertainty.Unknown;
  }
  override next(context: AddCleanPositionContext): CleanPositionDecision {
    const z = context.device.value.resources.Z;
    if (!context.canPostLift || context.clean.deadline_at !== null || !cleanLiftSourcesMatch(context) || z.position.value === null || z.position.value > (context.definition.snapshot.z_geometry?.lateral_max_steps ?? 0)
      || z.stopped.value !== true || cleanPumps(context).some(pump => pump.stopped.value !== true)) return context.pause(PauseReason.PreconditionFailed);
    const dependencies = context.dependencies(), progress = context.progress;
    const handoff = progress.action === ActionType.Add ? { stage: AddStage.Source, clean_progress: null }
      : { stage: WaterStage.Inspect, clean_progress: context.clean };
    const checked = validate[progress.action]({ ...progress, ...handoff, node_index: progress.node_index + 1, dependency_versions: dependencies });
    check(checked.valid); return immutableCopy({ kind: TransferPositionDecisionKind.Advance, next_progress: checked.value, dependency_versions: dependencies });
  }
}
const handlers: Readonly<Record<Stage, CleanPositionHandler>> = Object.freeze({
  [CleanStage.Inspect]: new InspectHandler(), [CleanStage.Lift]: new LiftHandler(), [CleanStage.Waste]: new WasteHandler(), [CleanStage.Lower]: new LowerHandler(),
  [CleanStage.PostLift]: new PostLiftHandler(), [CleanStage.Done]: new DoneHandler(),
});
export function nextPreCleanPosition(input: CleanPositionInput, definition?: ValidatedTaskDefinition): CleanPositionDecision {
  return AddCleanPositionContext.create(input, definition).decide();
}
