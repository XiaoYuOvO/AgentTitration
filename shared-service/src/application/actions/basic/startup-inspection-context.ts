import type { ActiveStartupProgress } from "../../../domain/active-action-progress.js";
import { StartupProgressSchema, StartupStage } from "../../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { startupRequiredResources } from "../../../domain/startup-resources.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { ActionContext } from "../core/index.js";

export enum StartupInspectionErrorCode { InvalidInput = "invalid_input" }
export class StartupInspectionError extends Error {
  readonly code = StartupInspectionErrorCode.InvalidInput;
  constructor() { super(StartupInspectionErrorCode.InvalidInput); this.name = "StartupInspectionError"; }
}
export function requireStartupInspection(condition: boolean): asserts condition { if (!condition) throw new StartupInspectionError(); }
export type StartupInspectionInput = Pick<ActionContext, "task" | "device" | "now_ms">;
const validId = createValidator(Uuid), validProgress = createValidator(StartupProgressSchema), validDevice = createValidator(SimulationDeviceEntitySchema);
const check: typeof requireStartupInspection = requireStartupInspection;
export function initialStartupProgress(definition: ValidatedTaskDefinition, node_id: string): ActiveStartupProgress {
  check(definition instanceof ValidatedTaskDefinition && definition.plan.move_list[0]?.action === ActionType.Start && validId(node_id).valid);
  const checked = validProgress({ schema_version: 1, action: ActionType.Start, action_id: definition.action_ids[0], action_index: 0,
    node_id, node_index: 0, stage: StartupStage.Inspect, completed: false, pending_unit_id: null,
    required_resources: startupRequiredResources(definition.plan, definition.snapshot.actions.standalone_clean_route, definition.snapshot.actions.attached_clean_route, definition.snapshot.device_mode, definition.snapshot.actions.water_pre_clean_in_action), resource_index: 0, board_index: 0,
    dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null, valve_version: null, liquid_path_version: null, sources: [] } });
  check(checked.valid && !checked.value.completed); return immutableCopy(checked.value);
}
export class StartupInspectionContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity,
    readonly device: SimulationDeviceEntity, readonly progress: ActiveStartupProgress, readonly now_ms: number) { Object.freeze(this); }
  get required_resources() { return this.progress.required_resources; }
  static create(input: StartupInspectionInput, fixed?: ValidatedTaskDefinition): StartupInspectionContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const value = task.value, actionProgress = value.progress;
    check(value.status === TaskStatus.Running && value.started_at !== null && value.action_index === 0 && value.pause === null
      && !value.cancel_intent && value.inflight_unit === null && value.finished_at === null && value.budgets.every(budget => budget.reserved_steps === "0"));
    check(actionProgress?.action === ActionType.Start && !actionProgress.completed);
    const progress = initialStartupProgress(definition, actionProgress.node_id); check(sameValue(actionProgress, progress));
    check(Number.isSafeInteger(input.now_ms) && Date.parse(value.updated_at) <= input.now_ms);
    const copied = { task, device: immutableCopy(input.device) };
    return new StartupInspectionContext(definition, copied.task, copied.device, progress, input.now_ms);
  }
}
