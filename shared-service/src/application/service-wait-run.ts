import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import type { Correlation } from "../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import type { TaskControlInput, TaskControlOperation } from "../../../contracts/src/task-control.js";
import type { SerialCoordinator } from "../ports/admission.js";
import { ActionDecisionRegistry } from "./actions/action-decision-registry.js";
import type { ServiceApplicationOptions } from "./service-application.js";
import { LocalTaskRunner, LocalTaskRunStatus } from "./tasks/actions/local-task-runner.js";
import type { LocalTaskFailureCode, LocalTaskRequest } from "./tasks/actions/local-task-runner.js";
import { transitionLocalTask } from "./tasks/actions/local-task-transition.js";

export class ServiceWaitRun {
  private readonly registry = new ActionDecisionRegistry();
  private readonly runner: LocalTaskRunner;
  private readonly actionIndex: number;
  private wake = new AbortController();
  private failure: LocalTaskFailureCode | null = null;

  constructor(private readonly options: ServiceApplicationOptions, initial_task: SimulationTaskEntity,
    private readonly node_ids: readonly string[], private readonly correlation: Correlation) {
    this.actionIndex = initial_task.value.action_index;
    this.runner = new LocalTaskRunner({ initial_task, registry: this.registry, storage: options.storage, commits: options.store,
      context: task => this.context(task) });
  }

  private context(task: SimulationTaskEntity) { return { ...this.options.context(task), now_ms: this.options.clock.now() }; }

  manages(task: SimulationTaskEntity): boolean {
    const current = this.runner.currentTask;
    return current.entity_id === task.entity_id && current.version === task.version && task.value.action_index === this.actionIndex
      && task.value.plan.move_list[task.value.action_index]?.action === ActionType.Wait;
  }

  prepare(kind: TaskControlOperation, input: TaskControlInput, correlation: Correlation, next_id = this.options.uuid): LocalTaskRequest {
    const task = this.runner.currentTask;
    const operation = kind === TaskCommitOperation.Pause ? { kind, expected_task_version: input.expected_task_version, pause_id: next_id() }
      : { kind, expected_task_version: input.expected_task_version };
    transitionLocalTask({ ...this.context(task), task }, operation, this.registry);
    return { operation, commit_id: next_id(), correlation };
  }

  async control(request: LocalTaskRequest) {
    const result = await this.runner.execute(request);
    if (result.status === LocalTaskRunStatus.Blocked) this.failure = result.code;
    if (result.status === LocalTaskRunStatus.Published || this.failure !== null) this.wake.abort();
    return result;
  }

  async drive(serial: SerialCoordinator): Promise<LocalTaskFailureCode | null> {
    const shutdown = this.options.shutdown_signal;
    while (!shutdown?.aborted) {
      if (this.failure !== null) return this.failure;
      const task = this.runner.currentTask.value;
      if (task.status === TaskStatus.Succeeded || task.status === TaskStatus.Cancelled) return null;
      if (task.action_index !== this.actionIndex) return null;
      if (task.status === TaskStatus.Paused) { await this.wait(null); continue; }
      const remaining = task.progress?.action === ActionType.Wait && task.progress.deadline_at !== null
        ? Date.parse(task.progress.deadline_at) - this.options.clock.now() : 0;
      if (remaining > 0) { await this.wait(remaining); continue; }
      const result = await serial.run(() => this.runner.execute({
        operation: { kind: TaskCommitOperation.Advance, node_id: this.node_ids[task.action_index]! },
        commit_id: this.options.uuid(), correlation: { ...this.correlation, action_id: task.action_ids[task.action_index]!, operation_id: this.options.uuid() },
      }));
      if (result.status === LocalTaskRunStatus.Blocked || result.status === LocalTaskRunStatus.Rejected) return result.code;
    }
    return null;
  }

  private async wait(ms: number | null): Promise<void> {
    this.wake = new AbortController();
    const shutdown = this.options.shutdown_signal;
    const signal = shutdown ? AbortSignal.any([this.wake.signal, shutdown]) : this.wake.signal;
    if (signal.aborted) return;
    if (ms === null) {
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      return;
    }
    try { await this.options.clock.sleep(ms, signal); }
    catch (cause) { if (!signal.aborted) throw cause; }
  }
}
