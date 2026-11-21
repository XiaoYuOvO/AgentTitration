import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import type { ActionResult } from "../../../../../contracts/src/action-decision.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import type { SimulationTask, SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../../contracts/src/task-commit.js";
import type { LocalTaskOperation } from "../../../../../contracts/src/task-runtime-schema.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { sameValue } from "../../../domain/collections.js";
import { NumericError } from "../../../domain/numeric.js";
import { WaitDecisionError, WaitDecisionErrorCode } from "../../../domain/wait-decision.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { ActionContext } from "../../actions/action-command.js";
import { ActionRegistryError } from "../../actions/action-decision-registry.js";
import type { ActionDecisionRegistry } from "../../actions/action-decision-registry.js";
import { checkLocal, LocalTaskContext, LocalTaskTransitionError, LocalTaskTransitionErrorCode, WaitAdvanceContext } from "./local-task-context.js";

export { LocalTaskTransitionError, LocalTaskTransitionErrorCode } from "./local-task-context.js";
export type { LocalTaskOperation } from "../../../../../contracts/src/task-runtime-schema.js";
export type LocalTaskTransition = Readonly<{
  event_type: JournalEventType.EffectCommitted | JournalEventType.TaskControlCommitted;
  task: SimulationTaskEntity;
  action_result: ActionResult | null;
}>;
const E = LocalTaskTransitionErrorCode;
const maximum = Number.MAX_SAFE_INTEGER;
function candidate(context: LocalTaskContext, value: SimulationTask, action_result: ActionResult | null = null): LocalTaskTransition {
  const entity = context.entity;
  checkLocal(entity.value.budgets.every((budget) => budget.reserved_steps === "0"), E.InvalidState);
  const managed = value.status !== entity.value.status;
  const progressed = value.action_index !== entity.value.action_index || !sameValue(value.progress, entity.value.progress);
  checkLocal(entity.version < maximum && (!managed || entity.value.task_version < maximum)
    && (!progressed || entity.value.progress_seq < maximum), E.ResourceExhausted);
  const task = context.definition.current({ ...entity, version: entity.version + 1, value: {
    ...value, updated_at: context.now, task_version: entity.value.task_version + (managed ? 1 : 0),
    progress_seq: entity.value.progress_seq + (progressed ? 1 : 0),
  } });
  checkLocal(task !== undefined, E.InvalidDecision);
  return { event_type: managed ? JournalEventType.TaskControlCommitted : JournalEventType.EffectCommitted,
    task, action_result: structuredClone(action_result) };
}

type OperationOf<K extends LocalTaskOperation["kind"]> = Extract<LocalTaskOperation, { kind: K }>;
abstract class LocalTaskHandler<K extends LocalTaskOperation["kind"]> {
  abstract transition(context: LocalTaskContext, operation: OperationOf<K>, registry: ActionDecisionRegistry): LocalTaskTransition | null;
  protected management(context: LocalTaskContext, operation: { expected_task_version: number }): void {
    context.checkManagementVersion(operation.expected_task_version);
    context.requireWaitExecution();
  }
}
class AdvanceHandler extends LocalTaskHandler<TaskCommitOperation.Advance> {
  override transition(context: LocalTaskContext, operation: OperationOf<TaskCommitOperation.Advance>, registry: ActionDecisionRegistry): LocalTaskTransition | null {
    const task = context.task;
    if (task.status !== TaskStatus.Accepted && task.status !== TaskStatus.Running) return null;
    if (task.status === TaskStatus.Accepted) {
      context.requireWaitExecution();
      return candidate(context, { ...task, status: TaskStatus.Running, started_at: context.now });
    }
    const wait = WaitAdvanceContext.create(context, registry, operation.node_id), decision = wait.decide();
    if (decision.kind === ActionDecisionKind.Wait) {
      if (sameValue(task.progress, decision.next_progress)) return null;
      return candidate(context, { ...task, progress: decision.next_progress });
    }
    const last = task.action_index === task.plan.move_list.length - 1;
    return candidate(context, { ...task, progress: last ? decision.result.progress : null,
      action_index: task.action_index + (last ? 0 : 1), status: last ? TaskStatus.Succeeded : TaskStatus.Running,
      finished_at: last ? context.now : null }, decision.result);
  }
}
class PauseHandler extends LocalTaskHandler<TaskCommitOperation.Pause> {
  override transition(context: LocalTaskContext, operation: OperationOf<TaskCommitOperation.Pause>): LocalTaskTransition {
    this.management(context, operation);
    const task = context.task;
    checkLocal(task.status === TaskStatus.Accepted || task.status === TaskStatus.Running, E.InvalidState);
    return candidate(context, { ...task, status: TaskStatus.Paused, pause: {
      pause_id: operation.pause_id, action_id: context.action_id, reason: PauseReason.ManualPause, locked: false,
      required_items: [], reconciliation_id: null, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel],
    } });
  }
}
class ResumeHandler extends LocalTaskHandler<TaskCommitOperation.Resume> {
  override transition(context: LocalTaskContext, operation: OperationOf<TaskCommitOperation.Resume>): LocalTaskTransition {
    this.management(context, operation);
    checkLocal(context.task.status === TaskStatus.Paused, E.InvalidState);
    context.checkManualPause(TaskAllowedOperation.Resume);
    return candidate(context, { ...context.task, status: TaskStatus.Running, pause: null, started_at: context.task.started_at ?? context.now });
  }
}
class CancelHandler extends LocalTaskHandler<TaskCommitOperation.Cancel> {
  override transition(context: LocalTaskContext, operation: OperationOf<TaskCommitOperation.Cancel>): LocalTaskTransition {
    this.management(context, operation);
    const task = context.task;
    if (task.status === TaskStatus.Paused) context.checkManualPause(TaskAllowedOperation.Cancel);
    else checkLocal(task.status === TaskStatus.Accepted || task.status === TaskStatus.Running, E.InvalidState);
    return candidate(context, { ...task, status: TaskStatus.Cancelled, pause: null, cancel_intent: true, finished_at: context.now });
  }
}
const handlers: { readonly [K in LocalTaskOperation["kind"]]: LocalTaskHandler<K> } = Object.freeze({
  [TaskCommitOperation.Advance]: new AdvanceHandler(), [TaskCommitOperation.Pause]: new PauseHandler(),
  [TaskCommitOperation.Resume]: new ResumeHandler(), [TaskCommitOperation.Cancel]: new CancelHandler(),
});
const waitErrors: Readonly<Record<WaitDecisionErrorCode, LocalTaskTransitionErrorCode>> = {
  [WaitDecisionErrorCode.InvalidProgress]: E.InvalidTask,
  [WaitDecisionErrorCode.InvalidTime]: E.InvalidTime,
  [WaitDecisionErrorCode.ResourceExhausted]: E.ResourceExhausted,
};
function dispatch<K extends LocalTaskOperation["kind"]>(context: LocalTaskContext, operation: OperationOf<K>, registry: ActionDecisionRegistry): LocalTaskTransition | null {
  return handlers[operation.kind].transition(context, operation, registry);
}
export function transitionValidatedLocalTask(context: LocalTaskContext, registry: ActionDecisionRegistry): LocalTaskTransition | null {
  try { return dispatch(context, context.operation, registry); }
  catch (error) {
    if (error instanceof ActionRegistryError) throw new LocalTaskTransitionError(E.UnregisteredAction);
    if (error instanceof WaitDecisionError) throw new LocalTaskTransitionError(waitErrors[error.code]);
    if (error instanceof NumericError) throw new LocalTaskTransitionError(E.InvalidTask);
    throw error;
  }
}
export function transitionLocalTask(context: ActionContext, operation: LocalTaskOperation, registry: ActionDecisionRegistry,
  definition?: ValidatedTaskDefinition): LocalTaskTransition | null {
  return transitionValidatedLocalTask(LocalTaskContext.create(context, operation, definition), registry);
}
