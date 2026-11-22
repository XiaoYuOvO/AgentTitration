import type { ActiveAddProgress } from "../../../domain/active-action-progress.js";
import { AddProgressSchema, AddStage } from "../../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { ActionOf } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { quantizeVolumeNl, volumeMlToNl } from "../../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { ActionContext } from "../core/index.js";

export enum AddInspectionErrorCode { InvalidInput = "invalid_input" }
export class AddInspectionError extends Error {
  readonly code = AddInspectionErrorCode.InvalidInput;
  constructor() { super(AddInspectionErrorCode.InvalidInput); this.name = "AddInspectionError"; }
}
function check(condition: boolean): asserts condition { if (!condition) throw new AddInspectionError(); }
export type AddInspectionInput = Pick<ActionContext, "task" | "device">;
const validId = createValidator(Uuid), validProgress = createValidator(AddProgressSchema), validDevice = createValidator(SimulationDeviceEntitySchema);
function totalSteps(definition: ValidatedTaskDefinition, action: Readonly<ActionOf<ActionType.Add>>): string {
  const total = quantizeVolumeNl(volumeMlToNl(action.volume_ml), definition.snapshot.calibrations.SYRINGE);
  check(total > 0n); return total.toString();
}
export function initialAddProgress(definition: ValidatedTaskDefinition, action_index: number, node_id: string): ActiveAddProgress {
  check(definition instanceof ValidatedTaskDefinition && Number.isSafeInteger(action_index) && action_index >= 0 && validId(node_id).valid);
  const action = definition.plan.move_list[action_index], action_id = definition.action_ids[action_index];
  check(action?.action === ActionType.Add && action_id !== undefined);
  const checked = validProgress({ schema_version: 1, action: ActionType.Add, action_id, action_index, node_id, node_index: 0,
    stage: AddStage.Inspect, completed: false, pending_unit_id: null, total_steps: totalSteps(definition, action), delivered_steps: "0",
    batch_index: 0, batch_steps: "0", transfer_progress: null, clean_progress: null,
    dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null, valve_version: null, liquid_path_version: null, sources: [] } });
  check(checked.valid && !checked.value.completed); return immutableCopy(checked.value);
}
function currentActionProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, action = definition.plan.move_list[value.action_index], actionProgress = value.progress;
  check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Add && actionProgress?.action === ActionType.Add && !actionProgress.completed);
  check(actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.action_index === value.action_index && actionProgress.pending_unit_id === null);
  check(actionProgress.stage === AddStage.Inspect && actionProgress.transfer_progress === null && actionProgress.clean_progress === null);
  check(actionProgress.total_steps === totalSteps(definition, action) && actionProgress.delivered_steps === "0" && actionProgress.batch_steps === "0" && actionProgress.batch_index === 0);
  check(actionProgress.node_index < Number.MAX_SAFE_INTEGER);
  return { action, actionProgress };
}
export class AddInspectionContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly progress: ActiveAddProgress, readonly action: Readonly<ActionOf<ActionType.Add>>, readonly clean_node_id: string) { Object.freeze(this); }
  static create(input: AddInspectionInput, clean_node_id: string, fixed?: ValidatedTaskDefinition): AddInspectionContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid);
    check(input.device.entity_id === input.device.value.device_id && validId(clean_node_id).valid);
    const copied = { task, device: immutableCopy(input.device) }, { action, actionProgress } = currentActionProgress(copied.task, definition);
    check(clean_node_id !== actionProgress.node_id);
    return new AddInspectionContext(definition, copied.task, copied.device, actionProgress, action, clean_node_id);
  }
}
