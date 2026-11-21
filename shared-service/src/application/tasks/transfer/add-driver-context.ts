import { isCleanBoundaryStage } from "../cleaning/clean-boundary-stages.js";
import { AddStage } from "../../../../../contracts/src/action-progress.js";
import type { AddProgress } from "../../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { requireAddExecution as check } from "./add-execution.js";
import type { AddExecutionRequest, AddExecutorOptions } from "./add-execution.js";

type Parent = Extract<AddProgress, { completed: false }>;
const validId = createValidator(Uuid), validDevice = createValidator(SimulationDeviceEntitySchema), stages = new Set<string>(Object.values(AddStage));
function isStage(stage: string): stage is AddStage { return stages.has(stage); }
function running(task: SimulationTaskEntity): void {
  const value = task.value;
  check(value.status === TaskStatus.Running || (value.status === TaskStatus.Accepted && value.progress === null && value.started_at === null));
  check(value.pause === null && !value.cancel_intent && value.inflight_unit === null && value.finished_at === null);
}
function currentParent(task: SimulationTaskEntity, request: AddExecutionRequest): Parent | null {
  const value = task.value, parent = value.progress;
  check(value.action_index === request.identity.action_index && value.action_ids[value.action_index] === request.identity.action_id);
  if (parent === null) return null;
  check(parent.action === ActionType.Add && !parent.completed && parent.pending_unit_id === null);
  check(parent.action_id === request.identity.action_id && parent.action_index === request.identity.action_index && parent.node_id === request.identity.node_id); return parent;
}
export class AddDriverContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly parent: Parent | null, readonly now_ms: number) { Object.freeze(this); }
  get stage(): AddStage { const stage = this.parent?.stage ?? AddStage.Inspect; check(isStage(stage)); return stage; }
  static initial(options: AddExecutorOptions, request: AddExecutionRequest, fixed?: ValidatedTaskDefinition): AddDriverContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(options.store.readTask(request.task_id)); check(definition !== undefined && validId(request.identity.node_id).valid);
    const context = AddDriverContext.read(options, request, definition), clean = context.parent?.clean_progress;
    const waiting = (context.stage === AddStage.PreClean || context.stage === AddStage.PostClean)
      && (clean?.stage === CleanStage.Settle || (fixed !== undefined && isCleanBoundaryStage(clean?.stage)));
    check(context.task.value.task_version === request.expected_task_version && (context.stage === AddStage.Inspect || waiting)); return context;
  }
  static read(options: AddExecutorOptions, request: AddExecutionRequest, definition: ValidatedTaskDefinition): AddDriverContext {
    const task = definition.current(options.store.readTask(request.task_id)), device = options.store.readDevice(options.device_id); check(task !== undefined && device !== null && validDevice(device).valid);
    running(task); const parent = currentParent(task, request);
    check(definition.plan.move_list[task.value.action_index]?.action === ActionType.Add && device.entity_id === device.value.device_id);
    return new AddDriverContext(definition, task, immutableCopy(device), parent, options.now());
  }
  childRequest(request: AddExecutionRequest): AddExecutionRequest {
    const node_id = this.parent?.transfer_progress?.node_id ?? this.parent?.clean_progress?.node_id; check(node_id !== undefined);
    return { ...request, expected_task_version: this.task.value.task_version, identity: { ...request.identity, node_id } };
  }
}
