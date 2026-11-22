import { inspectionTimestamp } from "../core/task-inspection-state.js";
import type { ActiveStartupProgress } from "../../../domain/active-action-progress.js";
import { versionIncrement } from "../../../domain/numeric.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { initialStartupProgress, requireStartupInspection as check } from "../../actions/startup-inspection-context.js";
import type { StartupInspectionInput } from "../../actions/startup-inspection-context.js";

export const nextStartupVersion = versionIncrement(check);
export function startupTaskTimestamp(task: SimulationTaskEntity, now_ms: number): string {
  return inspectionTimestamp(task, now_ms, check);
}
function runningTask(task: SimulationTaskEntity, progress: ActiveStartupProgress, now: string): SimulationTaskEntity {
  const value = task.value;
  check(value.action_index === 0 && (value.status === TaskStatus.Accepted || value.status === TaskStatus.Running));
  check(value.pause === null && value.inflight_unit === null && !value.cancel_intent && value.finished_at === null
    && value.budgets.every(budget => budget.used_steps === "0" && budget.reserved_steps === "0"));
  if (value.status === TaskStatus.Accepted) check(value.started_at === null && value.progress === null);
  else check(value.started_at !== null && (value.progress === null || sameValue(value.progress, progress)));
  return { ...task, value: { ...value, status: TaskStatus.Running, started_at: value.started_at ?? now, progress } };
}
export class StartupTaskContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly running: SimulationTaskEntity,
    readonly progress: ActiveStartupProgress, readonly now: string) { Object.freeze(this); }
  static create(input: StartupInspectionInput, parent_node_id: string, fixed?: ValidatedTaskDefinition): StartupTaskContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); check(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); check(task !== undefined);
    const now = startupTaskTimestamp(task, input.now_ms), progress = initialStartupProgress(definition, parent_node_id);
    const captured = immutableCopy({ task, running: runningTask(task, progress, now) });
    return new StartupTaskContext(definition, captured.task, captured.running, progress, now);
  }
}
