import type { ActiveDropwiseProgress } from "../../../../domain/active-action-progress.js";
import { isCleanBoundaryStage } from "../../cleaning/index.js";
import { DropwiseStage } from "../../../../../../contracts/src/action-progress.js";
import { CleanStage, TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../../../contracts/src/common.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { requireDropwiseExecution as check } from "./dropwise-execution.js";
import type { DropwiseExecutionRequest, DropwiseExecutorOptions } from "./dropwise-execution.js";

const validId = createValidator(Uuid), validDevice = createValidator(SimulationDeviceEntitySchema);
function running(task: SimulationTaskEntity): void {
  const value = task.value;
  check((value.status === TaskStatus.Running && value.started_at !== null)
    || (value.status === TaskStatus.Accepted && value.action_index === 0 && value.progress === null && value.started_at === null));
  check(value.pause === null && !value.cancel_intent && value.inflight_unit === null && value.finished_at === null);
}
function currentActionProgress(task: SimulationTaskEntity, request: DropwiseExecutionRequest): ActiveDropwiseProgress | null {
  const value = task.value, actionProgress = value.progress;
  check(value.action_index === request.identity.action_index && value.action_ids[value.action_index] === request.identity.action_id);
  if (actionProgress === null) return null;
  check(actionProgress.action === ActionType.Dropwise && !actionProgress.completed && actionProgress.pending_unit_id === null);
  check(actionProgress.action_id === request.identity.action_id && actionProgress.action_index === request.identity.action_index && actionProgress.node_id === request.identity.node_id); return actionProgress;
}
export class DropwiseDriverContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly actionProgress: ActiveDropwiseProgress | null, readonly now_ms: number) { Object.freeze(this); }
  get stage(): DropwiseStage { return this.actionProgress?.stage ?? DropwiseStage.Inspect; }
  static initial(options: DropwiseExecutorOptions, request: DropwiseExecutionRequest, fixed?: ValidatedTaskDefinition): DropwiseDriverContext {
    const captured = ValidatedTaskDefinition.capture(options.store.readTask(request.task_id), fixed); check(captured !== undefined && validId(request.identity.node_id).valid);
    const context = this.read(options, request, captured.definition, captured.task);
    const waiting = (context.stage === DropwiseStage.Dispense && context.actionProgress?.transfer_progress?.stage === TransferStage.Pump)
      || (context.stage === DropwiseStage.PostClean && (context.actionProgress?.clean_progress?.stage === CleanStage.Settle
        || (fixed !== undefined && (context.actionProgress?.clean_progress?.stage === CleanStage.Inspect || isCleanBoundaryStage(context.actionProgress?.clean_progress?.stage)))));
    check(context.task.value.task_version === request.expected_task_version && (context.stage === DropwiseStage.Inspect || waiting)); return context;
  }
  static read(options: DropwiseExecutorOptions, request: DropwiseExecutionRequest, definition: ValidatedTaskDefinition, source = options.store.readTask(request.task_id)): DropwiseDriverContext {
    const task = definition.current(source), device = options.store.readDevice(options.device_id); check(task !== undefined && device !== null && validDevice(device).valid);
    running(task); const actionProgress = currentActionProgress(task, request), action = definition.plan.move_list[task.value.action_index];
    check(action?.action === ActionType.Dropwise && device.entity_id === device.value.device_id);
    return new DropwiseDriverContext(definition, task, immutableCopy(device), actionProgress, options.now());
  }
  get postCleanCount(): number {
    const action = this.definition.plan.move_list[this.task.value.action_index]; check(action?.action === ActionType.Dropwise); return action.post_clean_count ?? 0;
  }
  cleanRequest(request: DropwiseExecutionRequest): DropwiseExecutionRequest {
    const node_id = this.actionProgress?.clean_progress?.node_id; check(node_id !== undefined);
    return { ...request, expected_task_version: this.task.value.task_version, identity: { ...request.identity, node_id } };
  }
  childRequest(request: DropwiseExecutionRequest): DropwiseExecutionRequest {
    const node_id = this.actionProgress?.transfer_progress?.node_id; check(node_id !== undefined);
    return { ...request, expected_task_version: this.task.value.task_version, identity: { ...request.identity, node_id } };
  }
}
