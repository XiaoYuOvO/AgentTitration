import { ActionType } from "../../../../contracts/src/plan.js";
import type { Plan } from "../../../../contracts/src/plan.js";
import type { DeepReadonly } from "../../../../contracts/src/common.js";
import type { RequestContext } from "../../../../contracts/src/runtime.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import type { ServiceApplicationOptions } from "../service-application.js";
import { actionDrivers, prepareTask, ServiceSequenceCode } from "../service-task-drivers.js";
import type { PreparedAction, PreparedServiceTask, PreparedTaskData, SequenceStep, ServiceTaskFailureCode } from "../service-task-drivers.js";
import { WaterLifecycleError, WaterLifecycleErrorCode } from "../tasks/transfer/water-lifecycle-types.js";
import { AddIntakeError } from "../tasks/transfer/add-intake-context.js";
import { DropwiseIntakeError } from "../tasks/transfer/dropwise-intake-context.js";
import { UvTransitionError } from "../tasks/actions/uv-task-types.js";
import { StartupArmError } from "../tasks/actions/startup-arm-transition.js";
import { WaterPositionError } from "../tasks/primitives/position-transition-support.js";

export function supportedServiceActions(options: ServiceApplicationOptions): readonly ActionType[] {
  return Object.freeze(Object.values(ActionType).filter(action => actionDrivers[action].available(options)));
}

function canStartNextAction(task: SimulationTaskEntity | null, previous: SimulationTaskEntity): task is SimulationTaskEntity {
  return task !== null && task.entity_id === previous.entity_id && task.version > previous.version
    && task.value.status === TaskStatus.Running && task.value.action_index === previous.value.action_index + 1
    && task.value.progress === null && task.value.inflight_unit === null;
}

export class ActionRegistry {
  readonly supportedActions: readonly ActionType[];
  constructor(private readonly options: ServiceApplicationOptions) { this.supportedActions = supportedServiceActions(options); }
  supports(plan: DeepReadonly<Plan>): boolean {
    return plan.move_list.length > 0 && plan.move_list.every(action => this.supportedActions.includes(action.action));
  }
  private forTask(prepared: PreparedTaskData, task: SimulationTaskEntity): PreparedAction {
    const action = task.value.plan.move_list[task.value.action_index];
    if (!action || !this.supportedActions.includes(action.action)) throw new WaterLifecycleError(WaterLifecycleErrorCode.InvalidState);
    return actionDrivers[action.action].prepare(this.options, prepared, task);
  }
  prepare(context: RequestContext, plan: Plan): PreparedServiceTask {
    const prepared = prepareTask(this.options, context, plan), initial = prepared.draft.changes[0].replacement;
    const first = this.forTask(prepared, initial);
    return { ...prepared, ...first, drive: (...runtime) => this.drive(prepared, initial, first, runtime) };
  }
  private async afterAction(store: Parameters<SequenceStep>[0], task_id: string) {
    let current = store.readTask(task_id);
    while (current?.value.status === TaskStatus.Paused && this.options.wait_for_device_control && !this.options.shutdown_signal?.aborted) {
      await this.options.wait_for_device_control(current);
      current = store.readTask(task_id);
    }
    return current;
  }
  async drive(prepared: PreparedTaskData, initial: SimulationTaskEntity, first: PreparedAction,
    runtime: Parameters<SequenceStep>): Promise<ServiceTaskFailureCode | null> {
    let task = initial, step = first;
    while (!this.options.shutdown_signal?.aborted) {
      const failure = await step.drive(...runtime);
      if (failure !== null) return failure;
      const current = await this.afterAction(runtime[0], task.entity_id);
      if (current?.value.status === TaskStatus.Cancelled) return null;
      if (task.value.action_index + 1 === task.value.plan.move_list.length) return null;
      if (!canStartNextAction(current, task)) return ServiceSequenceCode.InvalidHandoff;
      task = current;
      try { step = this.forTask(prepared, task); }
      catch (error) {
        if (error instanceof WaterLifecycleError || error instanceof AddIntakeError || error instanceof DropwiseIntakeError
          || error instanceof UvTransitionError || error instanceof WaterPositionError || error instanceof StartupArmError) return error.code;
        throw error;
      }
    }
    return ServiceSequenceCode.InvalidHandoff;
  }
}
