import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { TitrationProgressSchema, TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { ActionOf } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { VisionProjectSnapshot } from "../../../../../contracts/src/vision-project.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { NumericError, volumeMlToNl } from "../../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { ActionContext, ActionIdentity } from "../core/index.js";

export enum TitrationInspectionErrorCode { InvalidInput = "invalid_input" }
export class TitrationInspectionError extends Error {
  readonly code = TitrationInspectionErrorCode.InvalidInput;
  constructor() { super(TitrationInspectionErrorCode.InvalidInput); this.name = "TitrationInspectionError"; }
}
function check(condition: boolean): asserts condition { if (!condition) throw new TitrationInspectionError(); }
export type TitrationInspectionInput = Pick<ActionContext, "task" | "device">;
const validId = createValidator(Uuid), validProgress = createValidator(TitrationProgressSchema), validDevice = createValidator(SimulationDeviceEntitySchema);
function initialBudgetNl(volume_ml: number): string {
  try { return volumeMlToNl(volume_ml).toString(); }
  catch (error) { if (error instanceof NumericError) throw new TitrationInspectionError(); throw error; }
}

export function initialTitrationProgress(definition: ValidatedTaskDefinition, identity: ActionIdentity<ActionType.Titrate>, plan_revision: number): ActiveTitrationProgress {
  check(definition instanceof ValidatedTaskDefinition && Number.isSafeInteger(identity.action_index) && identity.action_index >= 0
    && validId(identity.node_id).valid && validId(identity.vision_session_id).valid);
  const action = definition.plan.move_list[identity.action_index];
  check(action?.action === ActionType.Titrate && definition.action_ids[identity.action_index] === identity.action_id);
  const checked = validProgress({ schema_version: 1, action: ActionType.Titrate, action_id: identity.action_id, action_index: identity.action_index,
    node_id: identity.node_id, node_index: 0, stage: TitrationStage.Inspect, completed: false, pending_unit_id: null,
    vision_session_id: identity.vision_session_id, plan_revision, budget_nl: initialBudgetNl(action.volume_ml), used_steps: "0", reserved_steps: "0",
    dose_epoch: null, active_segment: null, refill_request: null, final_review: null, endpoint: null, refill_stage: null, clean_progress: null, transfer_progress: null,
    dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null, valve_version: null, liquid_path_version: null, sources: [] } });
  check(checked.valid && !checked.value.completed); return immutableCopy(checked.value);
}
export function requireInitialTitrationBudget(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, actionProgress: ActiveTitrationProgress): void {
  const budget = findUnique(task.value.budgets, entry => entry.action_id === actionProgress.action_id && entry.action_index === actionProgress.action_index), calibration = definition.snapshot.calibrations.SYRINGE;
  check(budget !== undefined && budget.budget_nl === actionProgress.budget_nl && budget.used_steps === "0" && budget.reserved_steps === "0"
    && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version && task.value.budgets.every(entry => entry.reserved_steps === "0"));
}
function currentActionProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, action = definition.plan.move_list[value.action_index], actionProgress = value.progress;
  check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null && value.finished_at === null);
  check(action?.action === ActionType.Titrate && actionProgress?.action === ActionType.Titrate && !actionProgress.completed);
  check(sameValue(actionProgress, initialTitrationProgress(definition, { action_id: actionProgress.action_id, action_index: value.action_index,
    node_id: actionProgress.node_id, vision_session_id: actionProgress.vision_session_id }, value.plan_revision)));
  requireInitialTitrationBudget(task, definition, actionProgress);
  return { action, actionProgress };
}
export function fixedTitrationProject(definition: ValidatedTaskDefinition, action: Readonly<ActionOf<ActionType.Titrate>>): VisionProjectSnapshot {
  const project = definition.project(action.vision_project_id, action.vision_project_version);
  check(project !== undefined); return project;
}
export class TitrationInspectionContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly progress: ActiveTitrationProgress, readonly action: Readonly<ActionOf<ActionType.Titrate>>, readonly project: VisionProjectSnapshot) { Object.freeze(this); }
  static create(input: TitrationInspectionInput, fixed?: ValidatedTaskDefinition): TitrationInspectionContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) }, { action, actionProgress } = currentActionProgress(copied.task, definition);
    return new TitrationInspectionContext(definition, copied.task, copied.device, actionProgress, action, fixedTitrationProject(definition, action));
  }
}
