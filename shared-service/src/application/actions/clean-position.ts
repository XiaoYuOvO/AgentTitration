import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { AddProgressSchema, AddStage } from "../../../../contracts/src/action-progress.js";
import type { AddProgress } from "../../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { CleanProgress } from "../../../../contracts/src/action-subprogress.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { PauseReason, TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import { TransferLocationError } from "../../domain/transfer-location.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "./action-command.js";
import { PositionMotionContext, positionDependencyVersions, TransferPositionDecisionKind, TransferPositionError } from "./position-motion.js";
import type { PositionMotionDecision, PositionStage } from "./position-motion.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

export enum CleanPositionErrorCode { InvalidInput = "invalid_input" }
export class CleanPositionError extends Error {
  readonly code = CleanPositionErrorCode.InvalidInput;
  constructor() { super(CleanPositionErrorCode.InvalidInput); this.name = "CleanPositionError"; }
}
export type CleanPositionDecision = PositionMotionDecision & Readonly<{ next_progress: AddProgress }>;
export type CleanPositionInput = Pick<ActionContext, "task" | "device">;
type Parent = Extract<AddProgress, { completed: false }>;
type Stage = CleanStage.Inspect | CleanStage.Lift | CleanStage.Waste | CleanStage.Lower;
const validDevice = createValidator(SimulationDeviceEntitySchema), validProgress = createValidator(AddProgressSchema);
function check(condition: boolean): asserts condition { if (!condition) throw new CleanPositionError(); }
function currentParent(task: SimulationTaskEntity, definition: ValidatedTaskDefinition): Parent {
  const value = task.value, parent = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.pause === null && value.inflight_unit === null && !value.cancel_intent);
  check(action?.action === ActionType.Add && parent?.action === ActionType.Add && !parent.completed);
  check(parent.action_id === value.action_ids[value.action_index] && parent.action_index === value.action_index && parent.pending_unit_id === null);
  check(parent.stage === AddStage.PreClean && parent.transfer_progress === null);
  const total = quantizeVolumeNl(volumeMlToNl(action.volume_ml), definition.snapshot.calibrations.SYRINGE);
  check(total > 0n && parent.total_steps === total.toString());
  check(parent.delivered_steps === "0" && parent.batch_steps === "0" && parent.batch_index === 0 && parent.node_index < Number.MAX_SAFE_INTEGER);
  return parent;
}
function currentClean(parent: Parent, definition: ValidatedTaskDefinition): Readonly<{ clean: CleanProgress; stage: Stage }> {
  const clean = parent.clean_progress, configuration = definition.snapshot.actions.pre_clean;
  check(clean !== null && clean.strategy === CleanStrategy.Pre && clean.cycle_index === 0);
  check(clean.cycle_count === configuration.cycles && clean.waste_id === configuration.waste_id);
  check(clean.pending_unit_id === null && clean.node_id !== parent.node_id);
  check(isStage(clean.stage)); return { clean, stage: clean.stage };
}
function isStage(stage: CleanStage): stage is Stage { return Object.hasOwn(handlers, stage); }
export class CleanPositionContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly progress: Parent, readonly clean: CleanProgress, readonly stage: Stage) { Object.freeze(this); }
  static create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): CleanPositionContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); check(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); check(task !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = immutableCopy({ task, device: input.device }), parent = currentParent(copied.task, definition), { clean, stage } = currentClean(parent, definition);
    return new CleanPositionContext(definition, copied.task, copied.device, parent, clean, stage);
  }
  get request() { return { kind: TransferLocationKind.Waste, waste_id: this.clean.waste_id } as const; }
  dependencies() { return intakeDependencyVersions(this.device, []); }
  pause(reason: PauseReason.DeviceNotReady | PauseReason.PreconditionFailed | PauseReason.DeviceUnknown): CleanPositionDecision {
    const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
    return immutableCopy({ kind: ActionDecisionKind.Pause, next_progress: this.progress, ...state });
  }
  success(decision: Exclude<PositionMotionDecision, { kind: ActionDecisionKind.Pause }>, stage: CleanStage): CleanPositionDecision {
    const dependencies = this.dependencies(), checked = validProgress({ ...this.progress, node_index: this.progress.node_index + 1,
      dependency_versions: dependencies, clean_progress: { ...this.clean, stage } });
    check(checked.valid); return immutableCopy({ ...decision, dependency_versions: dependencies, next_progress: checked.value });
  }
  decide(): CleanPositionDecision {
    const contents = this.device.value.liquid_path.syringe_contents;
    if (contents.knowledge === PhysicalKnowledge.Unknown || this.device.value.unresolved_effects.length > 0) return this.pause(PauseReason.DeviceUnknown);
    if (BigInt(contents.value.volume_nl.numerator) > 0n || !sameValue(this.progress.dependency_versions, this.dependencies())) return this.pause(PauseReason.PreconditionFailed);
    return handlers[this.stage].next(this);
  }
}
abstract class CleanPositionHandler { abstract next(context: CleanPositionContext): CleanPositionDecision; }
class InspectHandler extends CleanPositionHandler {
  override next(context: CleanPositionContext): CleanPositionDecision {
    try { context.definition.resolvePosition(context.request); }
    catch (error) { if (error instanceof TransferLocationError) return context.pause(PauseReason.PreconditionFailed); throw error; }
    return context.success({ kind: TransferPositionDecisionKind.Advance, dependency_versions: positionDependencyVersions(context.device) }, CleanStage.Lift);
  }
}
abstract class MotionHandler extends CleanPositionHandler {
  protected abstract readonly motion_stage: PositionStage;
  protected abstract readonly next_stage: CleanStage;
  override next(context: CleanPositionContext): CleanPositionDecision {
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
const handlers: Readonly<Record<Stage, CleanPositionHandler>> = Object.freeze({
  [CleanStage.Inspect]: new InspectHandler(), [CleanStage.Lift]: new LiftHandler(), [CleanStage.Waste]: new WasteHandler(), [CleanStage.Lower]: new LowerHandler(),
});
export function nextPreCleanPosition(input: CleanPositionInput, definition?: ValidatedTaskDefinition): CleanPositionDecision {
  return CleanPositionContext.create(input, definition).decide();
}
