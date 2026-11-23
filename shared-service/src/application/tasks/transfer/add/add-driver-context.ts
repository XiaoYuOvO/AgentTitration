import type { ActiveAddProgress } from "../../../../domain/active-action-progress.js";
import { isCleanBoundaryStage } from "../../cleaning/index.js";
import { AddStage } from "../../../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../../../contracts/src/common.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { requireAddExecution as check } from "./add-execution.js";
import type { AddExecutionRequest, AddExecutorOptions } from "./add-execution.js";

const validId = createValidator(Uuid), validDevice = createValidator(SimulationDeviceEntitySchema);
function running(task: SimulationTaskEntity): void {
  const value = task.value;
  check(value.status === TaskStatus.Running || (value.status === TaskStatus.Accepted && value.progress === null && value.started_at === null));
  check(value.pause === null && !value.cancel_intent && value.inflight_unit === null && value.finished_at === null);
}
function currentActionProgress(task: SimulationTaskEntity, request: AddExecutionRequest): ActiveAddProgress | null {
  const value = task.value, actionProgress = value.progress;
  check(value.action_index === request.identity.action_index && value.action_ids[value.action_index] === request.identity.action_id);
  if (actionProgress === null) return null;
  check(actionProgress.action === ActionType.Add && !actionProgress.completed && actionProgress.pending_unit_id === null);
  check(actionProgress.action_id === request.identity.action_id && actionProgress.action_index === request.identity.action_index && actionProgress.node_id === request.identity.node_id); return actionProgress;
}
export class AddDriverContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly actionProgress: ActiveAddProgress | null, readonly now_ms: number) { Object.freeze(this); }
  get stage(): AddStage { return this.actionProgress?.stage ?? AddStage.Inspect; }
  static initial(options: AddExecutorOptions, request: AddExecutionRequest, fixed?: ValidatedTaskDefinition): AddDriverContext {
    const captured = ValidatedTaskDefinition.capture(options.store.readTask(request.task_id), fixed); check(captured !== undefined && validId(request.identity.node_id).valid);
    const context = AddDriverContext.read(options, request, captured.definition, captured.task), clean = context.actionProgress?.clean_progress;
    const waiting = (context.stage === AddStage.PreClean || context.stage === AddStage.PostClean)
      && (clean?.stage === CleanStage.Settle || (fixed !== undefined && isCleanBoundaryStage(clean?.stage)));
    check(context.task.value.task_version === request.expected_task_version && (context.stage === AddStage.Inspect || waiting)); return context;
  }
  static read(options: AddExecutorOptions, request: AddExecutionRequest, definition: ValidatedTaskDefinition, source = options.store.readTask(request.task_id)): AddDriverContext {
    const task = definition.current(source), device = options.store.readDevice(options.device_id); check(task !== undefined && device !== null && validDevice(device).valid);
    running(task); const actionProgress = currentActionProgress(task, request);
    check(definition.plan.move_list[task.value.action_index]?.action === ActionType.Add && device.entity_id === device.value.device_id);
    return new AddDriverContext(definition, task, immutableCopy(device), actionProgress, options.now());
  }
  childRequest(request: AddExecutionRequest): AddExecutionRequest {
    const node_id = this.actionProgress?.transfer_progress?.node_id ?? this.actionProgress?.clean_progress?.node_id; check(node_id !== undefined);
    return { ...request, expected_task_version: this.task.value.task_version, identity: { ...request.identity, node_id } };
  }
}
