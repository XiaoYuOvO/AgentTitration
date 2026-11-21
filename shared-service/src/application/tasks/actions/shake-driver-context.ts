import { ShakeStage } from "../../../../../contracts/src/action-progress.js";
import type { ShakeProgress } from "../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { initialShakeTask } from "./shake-start.js";
import { requireShakeDriver as check } from "./shake-driver-execution.js";
import type { ShakeDriverOptions, ShakeDriverRequest } from "./shake-driver-execution.js";

const validDevice = createValidator(SimulationDeviceEntitySchema), stages = Object.freeze(Object.values(ShakeStage));
function isStage(stage: string): stage is ShakeStage { return stages.some(value => value === stage); }
function matchesIdentity(task: SimulationTaskEntity, progress: ShakeProgress, request: ShakeDriverRequest): boolean {
  return progress.action_index === task.value.action_index && progress.action_id === task.value.action_ids[task.value.action_index]
    && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index && progress.node_id === request.identity.node_id;
}
export class ShakeDriverContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly progress: ShakeProgress, readonly stage: ShakeStage, readonly now_ms: number) { Object.freeze(this); }
  static read(options: ShakeDriverOptions, request: ShakeDriverRequest, fixed?: ValidatedTaskDefinition): ShakeDriverContext {
    const stored = options.store.readTask(request.task_id), device = options.store.readDevice(options.device_id);
    const definition = fixed ?? ValidatedTaskDefinition.create(stored); check(definition !== undefined);
    const current = definition.current(stored); check(current !== undefined && device !== null && validDevice(device).valid);
    const now_ms = options.now(); check(Number.isSafeInteger(now_ms));
    const task = initialShakeTask(current, request.identity.node_id, now_ms);
    const value = task.value, progress = value.progress, action = definition.plan.move_list[value.action_index];
    check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
    check(action?.action === ActionType.Shake && progress?.action === ActionType.Shake && progress.pending_unit_id === null && isStage(progress.stage));
    check(matchesIdentity(task, progress, request));
    check(progress.cycle_count === action.cycles && progress.completed === (progress.stage === ShakeStage.Done)
      && (progress.completed ? progress.cycle_index === progress.cycle_count : progress.cycle_index < progress.cycle_count));
    check(progress.stage === ShakeStage.Inspect ? progress.origin_steps == null && progress.cycle_index === 0 : typeof progress.origin_steps === "number");
    check(progress.stage === ShakeStage.Dwell ? progress.deadline_at !== null : progress.deadline_at === null);
    return new ShakeDriverContext(definition, task, immutableCopy(device), progress, progress.stage, now_ms);
  }
}
