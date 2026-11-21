import { isCleanBoundaryStage } from "../cleaning/clean-boundary-stages.js";
import { DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import type { DropwiseProgress } from "../../../../../contracts/src/action-progress.js";
import { CleanStage, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { requireDropwiseExecution as check } from "./dropwise-execution.js";
import type { DropwiseExecutionRequest, DropwiseExecutorOptions } from "./dropwise-execution.js";

type Parent = Extract<DropwiseProgress, { completed: false }>;
const validId = createValidator(Uuid), validDevice = createValidator(SimulationDeviceEntitySchema), stages = new Set<string>(Object.values(DropwiseStage));
export function isDropwiseDriverStage(stage: string): stage is DropwiseStage { return stages.has(stage); }
function running(task: SimulationTaskEntity): void {
  const value = task.value;
  check((value.status === TaskStatus.Running && value.started_at !== null)
    || (value.status === TaskStatus.Accepted && value.action_index === 0 && value.progress === null && value.started_at === null));
  check(value.pause === null && !value.cancel_intent && value.inflight_unit === null && value.finished_at === null);
}
function currentParent(task: SimulationTaskEntity, request: DropwiseExecutionRequest): Parent | null {
  const value = task.value, parent = value.progress;
  check(value.action_index === request.identity.action_index && value.action_ids[value.action_index] === request.identity.action_id);
  if (parent === null) return null;
  check(parent.action === ActionType.Dropwise && !parent.completed && parent.pending_unit_id === null);
  check(parent.action_id === request.identity.action_id && parent.action_index === request.identity.action_index && parent.node_id === request.identity.node_id); return parent;
}
export class DropwiseDriverContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly parent: Parent | null, readonly now_ms: number) { Object.freeze(this); }
  get stage(): DropwiseStage { const stage = this.parent?.stage ?? DropwiseStage.Inspect; check(isDropwiseDriverStage(stage)); return stage; }
  static initial(options: DropwiseExecutorOptions, request: DropwiseExecutionRequest, fixed?: ValidatedTaskDefinition): DropwiseDriverContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(options.store.readTask(request.task_id)); check(definition !== undefined && validId(request.identity.node_id).valid);
    const context = this.read(options, request, definition);
    const waiting = (context.stage === DropwiseStage.Dispense && context.parent?.transfer_progress?.stage === TransferStage.Pump)
      || (context.stage === DropwiseStage.PostClean && (context.parent?.clean_progress?.stage === CleanStage.Settle
        || (fixed !== undefined && (context.parent?.clean_progress?.stage === CleanStage.Inspect || isCleanBoundaryStage(context.parent?.clean_progress?.stage)))));
    check(context.task.value.task_version === request.expected_task_version && (context.stage === DropwiseStage.Inspect || waiting)); return context;
  }
  static read(options: DropwiseExecutorOptions, request: DropwiseExecutionRequest, definition: ValidatedTaskDefinition): DropwiseDriverContext {
    const task = definition.current(options.store.readTask(request.task_id)), device = options.store.readDevice(options.device_id); check(task !== undefined && device !== null && validDevice(device).valid);
    running(task); const parent = currentParent(task, request), action = definition.plan.move_list[task.value.action_index];
    check(action?.action === ActionType.Dropwise && device.entity_id === device.value.device_id);
    return new DropwiseDriverContext(definition, task, immutableCopy(device), parent, options.now());
  }
  get postCleanCount(): number {
    const action = this.definition.plan.move_list[this.task.value.action_index]; check(action?.action === ActionType.Dropwise); return action.post_clean_count ?? 0;
  }
  cleanRequest(request: DropwiseExecutionRequest): DropwiseExecutionRequest {
    const node_id = this.parent?.clean_progress?.node_id; check(node_id !== undefined);
    return { ...request, expected_task_version: this.task.value.task_version, identity: { ...request.identity, node_id } };
  }
  childRequest(request: DropwiseExecutionRequest): DropwiseExecutionRequest {
    const node_id = this.parent?.transfer_progress?.node_id; check(node_id !== undefined);
    return { ...request, expected_task_version: this.task.value.task_version, identity: { ...request.identity, node_id } };
  }
}
