import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";

type TaskValue = SimulationTaskEntity["value"];
type Check = (condition: boolean) => void;

export function requireInspectionStart(value: TaskValue, check: Check): void {
  check(value.pause === null && value.inflight_unit === null && !value.cancel_intent && value.finished_at === null);
  if (value.status === TaskStatus.Accepted) {
    check(value.action_index === 0 && value.started_at === null && value.progress === null);
  } else {
    check(value.status === TaskStatus.Running && value.started_at !== null);
  }
}

export function inspectionTimestamp(task: SimulationTaskEntity, now_ms: number, check: Check): string {
  const { created_at, updated_at, started_at } = task.value;
  const created = Date.parse(created_at), updated = Date.parse(updated_at), now = new Date(now_ms);
  check(Number.isSafeInteger(now_ms) && Number.isFinite(now.getTime()) && created <= updated && updated <= now_ms);
  if (started_at !== null) {
    const started = Date.parse(started_at);
    check(created <= started && started <= updated);
  }
  return now.toISOString();
}

export function runningTimestamp(task: SimulationTaskEntity, now_ms: number, check: Check): string {
  check(task.value.started_at !== null);
  return inspectionTimestamp(task, now_ms, check);
}
