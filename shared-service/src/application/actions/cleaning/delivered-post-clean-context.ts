import { ActionType, ResiduePolicy } from "../../../../../contracts/src/plan.js";
import { residuePassSteps, CleanStage, CleanStrategy } from "../../../../../contracts/src/action-subprogress.js";
import type { CleanProgress } from "../../../../../contracts/src/action-subprogress.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { deliveredCleanContext } from "./delivered-clean-progress.js";
import { requireDropwiseIntake as check } from "../dropwise/index.js";
import { cleanLiftSourcesMatch, type CleanPositionInput } from "./clean-position.js";

const validDevice = createValidator(SimulationDeviceEntitySchema);
function requireSource(context: ReturnType<typeof deliveredCleanContext>): void {
  const source = findUnique(context.definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active
    && entry.grid.x === context.action.source.x && entry.grid.y === context.action.source.y), captured = context.actionProgress.dependency_versions.sources;
  check(source !== undefined && captured.length <= 1 && captured.every(entry => entry.source_id === source.source_id
    && entry.batch_id === source.batch_id && entry.source_version === source.version && entry.inventory_id === source.source_id));
}
export class DeliveredPostCleanContext {
  private constructor(private readonly delivered: ReturnType<typeof deliveredCleanContext>, readonly device: SimulationDeviceEntity, readonly clean: CleanProgress) { Object.freeze(this); }
  get definition() { return this.delivered.definition; }
  get task() { return this.delivered.task; }
  get progress() { return this.delivered.actionProgress; }
  static create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DeliveredPostCleanContext {
    const context = DeliveredPostCleanContext.capture(input, fixed); check(context.clean.cycle_index === 0 && context.clean.deadline_at === null);
    requireSource(context.delivered); return context;
  }
  static createIntake(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DeliveredPostCleanContext {
    const context = DeliveredPostCleanContext.capture(input, fixed);
    if (context.clean.cycle_index === 0) requireSource(context.delivered);
    else DeliveredPostCleanContext.requireCleanSource(context);
    check((context.clean.stage === CleanStage.IntakeValve || context.clean.stage === CleanStage.Aspirate) && context.clean.deadline_at === null);
    return context;
  }
  static createFilled(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DeliveredPostCleanContext {
    const context = DeliveredPostCleanContext.captureClean(input, fixed);
    check(context.clean.stage === CleanStage.Settle && context.clean.deadline_at !== null); return context;
  }
  static createDispenseValve(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DeliveredPostCleanContext {
    const context = DeliveredPostCleanContext.captureClean(input, fixed);
    check(context.clean.stage === CleanStage.DispenseValve && context.clean.deadline_at === null); return context;
  }
  static createParallel(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DeliveredPostCleanContext {
    const context = DeliveredPostCleanContext.captureClean(input, fixed);
    check(context.clean.stage === CleanStage.ParallelDispense && context.clean.deadline_at === null); return context;
  }
  static createPostLift(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DeliveredPostCleanContext {
    const context = DeliveredPostCleanContext.capture(input, fixed);
    check(context.clean.stage === CleanStage.PostLift && context.clean.cycle_index + 1 === context.clean.cycle_count
      && context.clean.deadline_at === null && (residuePassSteps(context.clean) !== undefined || cleanLiftSourcesMatch(context))); return context;
  }
  static createDone(input: CleanPositionInput, fixed?: ValidatedTaskDefinition) {
    const context = this.capture(input, fixed);
    check(context.clean.stage === CleanStage.Done && context.clean.cycle_index + 1 === context.clean.cycle_count && context.clean.deadline_at === null);
    return context;
  }
  static createCycle(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DeliveredPostCleanContext {
    const context = DeliveredPostCleanContext.capture(input, fixed);
    check(context.clean.stage === CleanStage.PostLift && context.clean.cycle_index + 1 < context.clean.cycle_count
      && context.clean.deadline_at === null && (residuePassSteps(context.clean) !== undefined || cleanLiftSourcesMatch(context))); return context;
  }
  private static captureClean(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DeliveredPostCleanContext {
    const context = DeliveredPostCleanContext.capture(input, fixed);
    if (residuePassSteps(context.clean)) requireSource(context.delivered);
    else DeliveredPostCleanContext.requireCleanSource(context);
    return context;
  }
  private static requireCleanSource(context: DeliveredPostCleanContext): void {
    const { definition, progress } = context;
    const source = findUnique(definition.snapshot.sources, entry => entry.source_id === definition.snapshot.bindings.syringe_clean), captured = progress.dependency_versions.sources[0];
    check(source !== undefined && source.active && source.kind === SourceContainerKind.Fixed && progress.dependency_versions.sources.length === 1 && captured !== undefined
      && captured.source_id === source.source_id && captured.batch_id === source.batch_id && captured.source_version === source.version && captured.inventory_id === source.source_id);
  }
  private static capture(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DeliveredPostCleanContext {
    const context = deliveredCleanContext(input.task, fixed), clean = context.actionProgress.clean_progress, count = context.action.post_clean_count ?? 0;
    check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    check(clean !== null && clean.strategy === CleanStrategy.Post && clean.cycle_index < clean.cycle_count && clean.cycle_count === count + Number(clean.residue_steps !== undefined)
      && (clean.residue_steps === undefined || (context.action.action === ActionType.Titrate && "residue_policy" in context.action && context.action.residue_policy === ResiduePolicy.DiscardToWaste))
      && clean.waste_id === context.definition.snapshot.actions.post_clean.waste_id && clean.pending_unit_id === null && clean.node_id !== context.actionProgress.node_id);
    return new DeliveredPostCleanContext(context, immutableCopy(input.device), clean);
  }
}
