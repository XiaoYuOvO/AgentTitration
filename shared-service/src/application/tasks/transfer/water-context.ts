import { WaterStage } from "../../../../../contracts/src/action-progress.js";
import type { WaterProgress } from "../../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { requireWaterExecution as check } from "./water-execution.js";
import type { WaterExecutionRequest, WaterExecutorOptions } from "./water-execution.js";

const validId = createValidator(Uuid);
export class WaterContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly parent: Extract<WaterProgress, { completed: false }> | null, readonly now_ms: number) { Object.freeze(this); }
  static initial(options: WaterExecutorOptions, request: WaterExecutionRequest): WaterContext {
    const captured = ValidatedTaskDefinition.capture(options.store.readTask(request.task_id)); check(captured !== undefined && validId(request.identity.node_id).valid);
    const context = WaterContext.read(options, request, captured.definition, captured.task);
    check(context.task.value.task_version === request.expected_task_version && (context.parent === null
      || (context.parent.stage === WaterStage.Inspect && context.parent.transfer_progress === null)));
    return context;
  }
  static read(options: WaterExecutorOptions, request: WaterExecutionRequest, definition: ValidatedTaskDefinition, source = options.store.readTask(request.task_id)): WaterContext {
    const task = definition.current(source), device = options.store.readDevice(options.device_id);
    check(task !== undefined && device !== null);
    const value = task.value, parent = value.progress;
    check(value.status === TaskStatus.Running || (value.status === TaskStatus.Accepted && parent === null && value.started_at === null));
    check(value.pause === null && !value.cancel_intent && value.inflight_unit === null);
    check(value.action_index === request.identity.action_index && value.action_ids[value.action_index] === request.identity.action_id
      && definition.plan.move_list[value.action_index]?.action === ActionType.Water);
    if (parent === null) return new WaterContext(definition, task, immutableCopy(device), null, options.now());
    check(parent.action === ActionType.Water && !parent.completed);
    check(parent.node_id === request.identity.node_id && parent.action_id === request.identity.action_id
      && parent.action_index === request.identity.action_index && parent.pending_unit_id === null);
    return new WaterContext(definition, task, immutableCopy(device), parent, options.now());
  }
  childRequest(request: WaterExecutionRequest) {
    check(this.parent?.transfer_progress !== null && this.parent?.transfer_progress !== undefined);
    return { ...request, expected_task_version: this.task.value.task_version, identity: { ...request.identity, node_id: this.parent.transfer_progress.node_id } };
  }
}
