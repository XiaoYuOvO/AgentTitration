import { TitrationProgressSchema, TitrationStage } from "../../../../contracts/src/action-progress.js";
import type { TitrationProgress } from "../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../contracts/src/common.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { ActionOf } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { createDefaultPlanLimits } from "../../../../contracts/src/snapshot-validation.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { VisionProjectSnapshot } from "../../../../contracts/src/vision-project.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { NumericError, volumeMlToNl } from "../../domain/numeric.js";
import { analyzeTaskAcceptanceResources } from "../../domain/task-acceptance-resources.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext, ActionIdentity } from "./action-command.js";

export enum TitrationInspectionErrorCode { InvalidInput = "invalid_input" }
export class TitrationInspectionError extends Error {
  readonly code = TitrationInspectionErrorCode.InvalidInput;
  constructor() { super(TitrationInspectionErrorCode.InvalidInput); this.name = "TitrationInspectionError"; }
}
function check(condition: boolean): asserts condition { if (!condition) throw new TitrationInspectionError(); }
type Parent = Extract<TitrationProgress, { completed: false }>;
export type TitrationInspectionInput = Pick<ActionContext, "task" | "device">;
const validId = createValidator(Uuid), validProgress = createValidator(TitrationProgressSchema), validDevice = createValidator(SimulationDeviceEntitySchema);
function initialBudgetNl(volume_ml: number): string {
  try { return volumeMlToNl(volume_ml).toString(); }
  catch (error) { if (error instanceof NumericError) throw new TitrationInspectionError(); throw error; }
}

export function initialTitrationProgress(definition: ValidatedTaskDefinition, identity: ActionIdentity<ActionType.Titrate>, plan_revision: number): Parent {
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
function checkBudget(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, parent: Parent): void {
  const budget = findUnique(task.value.budgets, entry => entry.action_id === parent.action_id && entry.action_index === parent.action_index), calibration = definition.snapshot.calibrations.SYRINGE;
  check(budget !== undefined && budget.budget_nl === parent.budget_nl && budget.used_steps === "0" && budget.reserved_steps === "0"
    && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version && task.value.budgets.every(entry => entry.reserved_steps === "0"));
}
function currentParent(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, action = definition.plan.move_list[value.action_index], parent = value.progress;
  check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null && value.finished_at === null);
  check(action?.action === ActionType.Titrate && parent?.action === ActionType.Titrate && !parent.completed);
  check(sameValue(parent, initialTitrationProgress(definition, { action_id: parent.action_id, action_index: value.action_index,
    node_id: parent.node_id, vision_session_id: parent.vision_session_id }, value.plan_revision)));
  checkBudget(task, definition, parent);
  return { action, parent };
}
export function fixedTitrationProject(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, action: Readonly<ActionOf<ActionType.Titrate>>): VisionProjectSnapshot {
  const resources = task.value.acceptance_resources; check(resources !== undefined);
  const analyzed = analyzeTaskAcceptanceResources(definition.plan, definition.snapshot, resources, createDefaultPlanLimits()); check(analyzed.valid);
  const project = findUnique(analyzed.value.resources.projects, entry => entry.vision_project_id === action.vision_project_id
    && entry.vision_project_version === action.vision_project_version);
  check(project !== undefined); return immutableCopy(project);
}
export class TitrationInspectionContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly progress: Parent, readonly action: Readonly<ActionOf<ActionType.Titrate>>, readonly project: VisionProjectSnapshot) { Object.freeze(this); }
  static create(input: TitrationInspectionInput, fixed?: ValidatedTaskDefinition): TitrationInspectionContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); check(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); check(task !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = immutableCopy({ task, device: input.device }), { action, parent } = currentParent(copied.task, definition);
    return new TitrationInspectionContext(definition, copied.task, copied.device, parent, action, fixedTitrationProject(copied.task, definition, action));
  }
}
