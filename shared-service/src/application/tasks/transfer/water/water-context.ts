import { waterPreCleanSatisfied } from "../../../../domain/water-route.js";
import type { ActiveWaterProgress } from "../../../../domain/active-action-progress.js";
import { WaterStage } from "../../../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../../../contracts/src/common.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { requireWaterExecution as check } from "./water-execution.js";
import type { WaterExecutionRequest, WaterExecutorOptions } from "./water-execution.js";

const validId = createValidator(Uuid);
export class WaterContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly actionProgress: ActiveWaterProgress | null, readonly now_ms: number) { Object.freeze(this); }
  static initial(options: WaterExecutorOptions, request: WaterExecutionRequest): WaterContext {
    const captured = ValidatedTaskDefinition.capture(options.store.readTask(request.task_id)); check(captured !== undefined && validId(request.identity.node_id).valid);
    const context = WaterContext.read(options, request, captured.definition, captured.task);
    check(context.task.value.task_version === request.expected_task_version && (context.actionProgress === null
      || (context.actionProgress.stage === WaterStage.Inspect && context.actionProgress.transfer_progress === null)));
    check(context.definition.snapshot.actions.water_pre_clean_in_action === true || waterPreCleanSatisfied(context.task.value, context.device.value));
    return context;
  }
  static read(options: WaterExecutorOptions, request: WaterExecutionRequest, definition: ValidatedTaskDefinition, source = options.store.readTask(request.task_id)): WaterContext {
    const task = definition.current(source), device = options.store.readDevice(options.device_id);
    check(task !== undefined && device !== null);
    const value = task.value, actionProgress = value.progress;
    check(value.status === TaskStatus.Running || (value.status === TaskStatus.Accepted && actionProgress === null && value.started_at === null));
    check(value.pause === null && !value.cancel_intent && value.inflight_unit === null);
    check(value.action_index === request.identity.action_index && value.action_ids[value.action_index] === request.identity.action_id
      && definition.plan.move_list[value.action_index]?.action === ActionType.Water);
    if (actionProgress === null) return new WaterContext(definition, task, immutableCopy(device), null, options.now());
    check(actionProgress.action === ActionType.Water && !actionProgress.completed);
    check(actionProgress.node_id === request.identity.node_id && actionProgress.action_id === request.identity.action_id
      && actionProgress.action_index === request.identity.action_index && actionProgress.pending_unit_id === null);
    return new WaterContext(definition, task, immutableCopy(device), actionProgress, options.now());
  }
  childRequest(request: WaterExecutionRequest) {
    check(this.actionProgress?.transfer_progress !== null && this.actionProgress?.transfer_progress !== undefined);
    return { ...request, expected_task_version: this.task.value.task_version, identity: { ...request.identity, node_id: this.actionProgress.transfer_progress.node_id } };
  }
}
