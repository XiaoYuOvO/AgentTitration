import type { ActiveAddProgress } from "../../../domain/active-action-progress.js";
import { AddStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy } from "../../../domain/collections.js";
import { quantizeVolumeNl, volumeMlToNl } from "../../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { AddCleanPositionContext, cleanLiftSourcesMatch, type CleanPositionInput } from "./clean-position.js";
import { requirePreClean as check } from "./pre-clean-context.js";
import { intakeDependencyVersions } from "../transfer/index.js";

type Task = AddCleanPositionContext["task"];
const validDevice = createValidator(SimulationDeviceEntitySchema);
function currentState(task: Task, definition: ValidatedTaskDefinition) {
  const value = task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Add && actionProgress?.action === ActionType.Add && !actionProgress.completed && actionProgress.stage === AddStage.PostClean);
  check(actionProgress.action_index === value.action_index && actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.pending_unit_id === null && actionProgress.transfer_progress === null);
  check(BigInt(actionProgress.batch_index) < BigInt(actionProgress.total_steps) && actionProgress.batch_steps === "0" && actionProgress.node_index < Number.MAX_SAFE_INTEGER);
  return { actionProgress, action };
}
function requireBudget(task: Task, definition: ValidatedTaskDefinition, { actionProgress, action }: ReturnType<typeof currentState>): void {
  const calibration = definition.snapshot.calibrations.SYRINGE, requested = volumeMlToNl(action.volume_ml), total = quantizeVolumeNl(requested, calibration);
  check(total > 0n && actionProgress.total_steps === total.toString() && actionProgress.delivered_steps === actionProgress.total_steps);
  const budget = findUnique(task.value.budgets, entry => entry.action_id === actionProgress.action_id && entry.action_index === actionProgress.action_index);
  check(budget !== undefined && budget.budget_nl === requested.toString() && budget.used_steps === actionProgress.delivered_steps && budget.reserved_steps === "0"
    && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version);
}
function requireSource(definition: ValidatedTaskDefinition, { actionProgress, action }: ReturnType<typeof currentState>): void {
  const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
  const sources = actionProgress.dependency_versions.sources, captured = sources[0];
  check(source !== undefined && source.active && sources.length === 1 && captured !== undefined && captured.source_id === source.source_id
    && captured.batch_id === source.batch_id && captured.source_version === source.version && captured.inventory_id === source.source_id);
}
function currentClean(definition: ValidatedTaskDefinition, { actionProgress, action }: ReturnType<typeof currentState>) {
  const clean = actionProgress.clean_progress;
  check(clean !== null && clean.strategy === CleanStrategy.Post && clean.cycle_index < clean.cycle_count && action.post_clean_count > 0
    && clean.cycle_count === action.post_clean_count && clean.waste_id === definition.snapshot.actions.post_clean.waste_id
    && clean.pending_unit_id === null && clean.node_id !== actionProgress.node_id);
  return clean;
}
export class AddPostCleanContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: Task, readonly device: SimulationDeviceEntity,
    readonly progress: ActiveAddProgress, readonly clean: AddCleanPositionContext["clean"]) { Object.freeze(this); }
  static create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): AddPostCleanContext {
    const context = AddPostCleanContext.capture(input, fixed); requireSource(context.definition, currentState(context.task, context.definition));
    check(context.clean.cycle_index === 0 && context.clean.deadline_at === null); return context;
  }
  static createIntake(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): AddPostCleanContext {
    const context = AddPostCleanContext.capture(input, fixed);
    if (context.clean.cycle_index === 0) requireSource(context.definition, currentState(context.task, context.definition));
    else AddPostCleanContext.requireCleanSource(context);
    check((context.clean.stage === CleanStage.IntakeValve || context.clean.stage === CleanStage.Aspirate) && context.clean.deadline_at === null);
    return context;
  }
  static createFilled(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): AddPostCleanContext {
    const context = AddPostCleanContext.captureClean(input, fixed);
    check(context.clean.stage === CleanStage.Settle && context.clean.deadline_at !== null); return context;
  }
  static createDispenseValve(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): AddPostCleanContext {
    const context = AddPostCleanContext.captureClean(input, fixed);
    check(context.clean.stage === CleanStage.DispenseValve && context.clean.deadline_at === null); return context;
  }
  static createParallel(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): AddPostCleanContext {
    const context = AddPostCleanContext.captureClean(input, fixed);
    check(context.clean.stage === CleanStage.ParallelDispense && context.clean.deadline_at === null); return context;
  }
  static createPostLift(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): AddPostCleanContext {
    const context = AddPostCleanContext.capture(input, fixed);
    check(context.clean.stage === CleanStage.PostLift && context.clean.cycle_index + 1 === context.clean.cycle_count && context.clean.deadline_at === null && cleanLiftSourcesMatch(context));
    return context;
  }
  static createCycle(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): AddPostCleanContext {
    const context = AddPostCleanContext.capture(input, fixed);
    check(context.clean.stage === CleanStage.PostLift && context.clean.cycle_index + 1 < context.clean.cycle_count && context.clean.deadline_at === null && cleanLiftSourcesMatch(context));
    return context;
  }
  private static captureClean(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): AddPostCleanContext {
    const context = AddPostCleanContext.capture(input, fixed); AddPostCleanContext.requireCleanSource(context); return context;
  }
  private static requireCleanSource(context: AddPostCleanContext): void {
    const { definition, progress: actionProgress } = context;
    const source = findUnique(definition.snapshot.sources, entry => entry.source_id === definition.snapshot.bindings.syringe_clean);
    const sources = actionProgress.dependency_versions.sources, captured = sources[0];
    check(source !== undefined && source.active && source.kind === SourceContainerKind.Fixed && sources.length === 1 && captured !== undefined
      && captured.source_id === source.source_id && captured.batch_id === source.batch_id && captured.source_version === source.version && captured.inventory_id === source.source_id);
  }
  private static capture(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): AddPostCleanContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) }, state = currentState(copied.task, definition);
    requireBudget(copied.task, definition, state);
    return new AddPostCleanContext(definition, copied.task, copied.device, state.actionProgress, currentClean(definition, state));
  }
}
export class PostCleanPositionContext extends AddCleanPositionContext {
  static override create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): PostCleanPositionContext {
    return this.fromParent(AddPostCleanContext.create(input, fixed));
  }
  static override fromParent(context: AddPostCleanContext): PostCleanPositionContext {
    const stage = context.clean.stage;
    check(stage === CleanStage.Inspect || stage === CleanStage.Lift || stage === CleanStage.Waste || stage === CleanStage.Lower);
    return new PostCleanPositionContext(context.definition, context.task, context.device, context.progress, context.clean, stage);
  }
  override dependencies(device: SimulationDeviceEntity = this.device) { return intakeDependencyVersions(device, this.progress.dependency_versions.sources); }
}
