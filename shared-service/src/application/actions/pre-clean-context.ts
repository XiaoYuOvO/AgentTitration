import { AddStage } from "../../../../contracts/src/action-progress.js";
import type { AddProgress } from "../../../../contracts/src/action-progress.js";
import { CleanStrategy } from "../../../../contracts/src/action-subprogress.js";
import type { CleanProgress } from "../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";
import { quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext } from "./action-command.js";

export enum CleanPositionErrorCode { InvalidInput = "invalid_input" }
export class CleanPositionError extends Error {
  readonly code = CleanPositionErrorCode.InvalidInput;
  constructor() { super(CleanPositionErrorCode.InvalidInput); this.name = "CleanPositionError"; }
}
export function requirePreClean(condition: boolean): asserts condition { if (!condition) throw new CleanPositionError(); }
export type PreCleanParent = Extract<AddProgress, { completed: false }>;
export type PreCleanInput = Pick<ActionContext, "task" | "device">;
const validDevice = createValidator(SimulationDeviceEntitySchema);
function currentParent(task: SimulationTaskEntity, definition: ValidatedTaskDefinition): PreCleanParent {
  const value = task.value, parent = value.progress, action = definition.plan.move_list[value.action_index];
  requirePreClean(value.status === TaskStatus.Running && value.pause === null && value.inflight_unit === null && !value.cancel_intent);
  requirePreClean(action?.action === ActionType.Add && parent?.action === ActionType.Add && !parent.completed);
  requirePreClean(parent.action_id === value.action_ids[value.action_index] && parent.action_index === value.action_index && parent.pending_unit_id === null);
  requirePreClean(parent.stage === AddStage.PreClean && parent.transfer_progress === null);
  const total = quantizeVolumeNl(volumeMlToNl(action.volume_ml), definition.snapshot.calibrations.SYRINGE);
  requirePreClean(total > 0n && parent.total_steps === total.toString());
  requirePreClean(parent.delivered_steps === "0" && parent.batch_steps === "0" && parent.batch_index === 0 && parent.node_index < Number.MAX_SAFE_INTEGER);
  return parent;
}
function currentClean(parent: PreCleanParent, definition: ValidatedTaskDefinition): CleanProgress {
  const clean = parent.clean_progress, configuration = definition.snapshot.actions.pre_clean;
  requirePreClean(clean !== null && clean.strategy === CleanStrategy.Pre && clean.cycle_index === 0);
  requirePreClean(clean.cycle_count === configuration.cycles && clean.waste_id === configuration.waste_id);
  requirePreClean(clean.pending_unit_id === null && clean.node_id !== parent.node_id); return clean;
}
export class PreCleanContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly progress: PreCleanParent, readonly clean: CleanProgress) { Object.freeze(this); }
  static create(input: PreCleanInput, fixed?: ValidatedTaskDefinition): PreCleanContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); requirePreClean(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); requirePreClean(task !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = immutableCopy({ task, device: input.device }), parent = currentParent(copied.task, definition), clean = currentClean(parent, definition);
    return new PreCleanContext(definition, copied.task, copied.device, parent, clean);
  }
}
