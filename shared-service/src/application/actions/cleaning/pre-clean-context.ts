import { cleanCycleSourceMatches } from "../transfer/index.js";
import type { ActiveAddProgress, ActiveWaterProgress } from "../../../domain/active-action-progress.js";
import { AddStage, WaterStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStrategy } from "../../../../../contracts/src/action-subprogress.js";
import type { CleanProgress } from "../../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy } from "../../../domain/collections.js";
import { nominalVolumeNl, quantizeVolumeNl, volumeMlToNl } from "../../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { ActionContext } from "../core/index.js";

export enum CleanPositionErrorCode { InvalidInput = "invalid_input" }
export class CleanPositionError extends Error {
  readonly code = CleanPositionErrorCode.InvalidInput;
  constructor() { super(CleanPositionErrorCode.InvalidInput); this.name = "CleanPositionError"; }
}
export function requirePreClean(condition: boolean): asserts condition { if (!condition) throw new CleanPositionError(); }
export type PreCleanInput = Pick<ActionContext, "task" | "device">;
const validDevice = createValidator(SimulationDeviceEntitySchema);
export type PreCleanAction = ActionType.Add | ActionType.Water;
export type NestedCleanProgress = ActiveAddProgress | ActiveWaterProgress;

export function preCleanProgress(progress: SimulationTaskEntity["value"]["progress"]): NestedCleanProgress | null {
  if (!progress || progress.completed) return null;
  if (progress.action === ActionType.Add && progress.stage === AddStage.PreClean) return progress;
  return progress.action === ActionType.Water && progress.stage === WaterStage.PreClean ? progress : null;
}

function currentActionProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition): NestedCleanProgress {
  const value = task.value, actionProgress = preCleanProgress(value.progress), action = definition.plan.move_list[value.action_index];
  requirePreClean(value.status === TaskStatus.Running && value.pause === null && value.inflight_unit === null && !value.cancel_intent);
  requirePreClean(actionProgress !== null && (action?.action === ActionType.Add || action?.action === ActionType.Water) && action.action === actionProgress.action);
  requirePreClean(actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.action_index === value.action_index && actionProgress.pending_unit_id === null);
  requirePreClean(actionProgress.transfer_progress === null);
  const total = quantizeVolumeNl(volumeMlToNl(action.volume_ml), definition.snapshot.calibrations.SYRINGE);
  requirePreClean(total > 0n && actionProgress.total_steps === total.toString());
  requirePreClean(actionProgress.delivered_steps === "0" && actionProgress.batch_steps === "0" && actionProgress.batch_index === 0 && actionProgress.node_index < Number.MAX_SAFE_INTEGER);
  const calibration = definition.snapshot.calibrations.SYRINGE, budget = findUnique(value.budgets, entry => entry.action_id === actionProgress.action_id && entry.action_index === actionProgress.action_index);
  requirePreClean(budget !== undefined && budget.budget_nl === volumeMlToNl(action.volume_ml).toString() && budget.used_steps === "0" && budget.reserved_steps === "0"
    && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version);
  return actionProgress;
}
function currentClean(actionProgress: NestedCleanProgress, definition: ValidatedTaskDefinition): CleanProgress {
  const clean = actionProgress.clean_progress, configuration = definition.snapshot.actions.pre_clean;
  requirePreClean(clean !== undefined && clean !== null && clean.strategy === CleanStrategy.Pre && clean.cycle_index < clean.cycle_count);
  requirePreClean(clean.cycle_count === configuration.cycles && clean.waste_id === configuration.waste_id);
  requirePreClean(clean.pending_unit_id === null && clean.node_id !== actionProgress.node_id);
  requirePreClean(cleanCycleSourceMatches(definition, clean, actionProgress.dependency_versions.sources));
  return clean;
}
export class AddPreCleanContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly progress: NestedCleanProgress, readonly clean: CleanProgress) { Object.freeze(this); }
  static create(input: PreCleanInput, fixed?: ValidatedTaskDefinition): AddPreCleanContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); requirePreClean(capturedTask !== undefined);
    const { definition, task } = capturedTask; requirePreClean(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) }, actionProgress = currentActionProgress(copied.task, definition), clean = currentClean(actionProgress, definition);
    return new AddPreCleanContext(definition, copied.task, copied.device, actionProgress, clean);
  }
}
export function requirePreCleanContents(context: AddPreCleanContext, source: AddPreCleanContext["definition"]["snapshot"]["sources"][number]): void {
  requireCleanContents(context, source, context.definition.snapshot.actions.pre_clean.aspirate.delta_steps);
}
export function requireCleanContents(context: Pick<AddPreCleanContext, "device" | "definition">, source: AddPreCleanContext["definition"]["snapshot"]["sources"][number], steps: number): void {
  const path = context.device.value.liquid_path, amount = nominalVolumeNl(BigInt(steps), context.definition.snapshot.calibrations.SYRINGE);
  requirePreClean(path.knowledge === StateCertainty.Known && path.syringe_contents.value.source_id === source.source_id && path.syringe_contents.value.batch_id === source.batch_id);
  const volume = path.syringe_contents.value.volume_nl;
  requirePreClean(BigInt(volume.numerator) * BigInt(amount.denominator) === BigInt(amount.numerator) * BigInt(volume.denominator));
}
