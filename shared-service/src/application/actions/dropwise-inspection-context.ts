import { DropwiseProgressSchema, DropwiseStage } from "../../../../contracts/src/action-progress.js";
import type { DropwiseProgress } from "../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../contracts/src/common.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { ActionOf } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { portionSteps, quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "./action-command.js";

export enum DropwiseInspectionErrorCode { InvalidInput = "invalid_input" }
export class DropwiseInspectionError extends Error {
  readonly code = DropwiseInspectionErrorCode.InvalidInput;
  constructor() { super(DropwiseInspectionErrorCode.InvalidInput); this.name = "DropwiseInspectionError"; }
}
function check(condition: boolean): asserts condition { if (!condition) throw new DropwiseInspectionError(); }
type Parent = Extract<DropwiseProgress, { completed: false }>;
export type DropwiseInspectionInput = Pick<ActionContext, "task" | "device">;
const validId = createValidator(Uuid), validProgress = createValidator(DropwiseProgressSchema), validDevice = createValidator(SimulationDeviceEntitySchema);
export function initialDropwiseProgress(definition: ValidatedTaskDefinition, action_index: number, node_id: string): Parent {
  check(definition instanceof ValidatedTaskDefinition && Number.isSafeInteger(action_index) && action_index >= 0 && validId(node_id).valid);
  const action = definition.plan.move_list[action_index], action_id = definition.action_ids[action_index];
  check(action?.action === ActionType.Dropwise && action_id !== undefined);
  const total = quantizeVolumeNl(volumeMlToNl(action.volume_ml), definition.snapshot.calibrations.SYRINGE), first = portionSteps(total, definition.snapshot.actions.dropwise_portions, 0);
  const checked = validProgress({ schema_version: 1, action: ActionType.Dropwise, action_id, action_index, node_id, node_index: 0,
    stage: DropwiseStage.Inspect, completed: false, pending_unit_id: null, total_steps: total.toString(), delivered_steps: "0",
    portion_index: 0, portion_steps: first.toString(), portion_delivered_steps: "0", batch_index: 0, deadline_at: null, clean_progress: null, transfer_progress: null,
    dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null, valve_version: null, liquid_path_version: null, sources: [] } });
  check(checked.valid && !checked.value.completed); return immutableCopy(checked.value);
}
function currentParent(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, action = definition.plan.move_list[value.action_index], parent = value.progress;
  check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null && value.finished_at === null);
  check(action?.action === ActionType.Dropwise && parent?.action === ActionType.Dropwise && !parent.completed);
  check(sameValue(parent, initialDropwiseProgress(definition, value.action_index, parent.node_id)));
  const budget = findUnique(value.budgets, entry => entry.action_id === parent.action_id && entry.action_index === parent.action_index), calibration = definition.snapshot.calibrations.SYRINGE;
  check(budget !== undefined && budget.budget_nl === volumeMlToNl(action.volume_ml).toString() && budget.used_steps === "0" && budget.reserved_steps === "0"
    && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version && value.budgets.every(entry => entry.reserved_steps === "0"));
  return { action, parent };
}
export class DropwiseInspectionContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly progress: Parent, readonly action: Readonly<ActionOf<ActionType.Dropwise>>) { Object.freeze(this); }
  static create(input: DropwiseInspectionInput, fixed?: ValidatedTaskDefinition): DropwiseInspectionContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); check(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); check(task !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = immutableCopy({ task, device: input.device }), { action, parent } = currentParent(copied.task, definition);
    return new DropwiseInspectionContext(definition, copied.task, copied.device, parent, action);
  }
}
