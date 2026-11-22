import { LocalTaskTransitionError } from "../../application/tasks/actions/local-task-context.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { controlFieldsMatch, controlTask, managementIdentity } from "./business-task-control-fields.js";
import { uvControlState } from "../../application/tasks/actions/uv-task-control.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { taskFaultMatches } from "./business-task-fault-matching.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";

export function hasTaskUnitRegistration(facts: ReadonlyMap<string, DurableFact>, task: SimulationTaskEntity, service_instance_id?: string): boolean {
  const unit = task.value.inflight_unit;
  if (unit?.kind !== ExecutionUnitKind.Device && unit?.kind !== ExecutionUnitKind.Parallel) return false;
  for (const fact of facts.values()) {
    if (fact.draft.event_type !== JournalEventType.ProtocolRegistered) continue;
    if (service_instance_id !== undefined && fact.service_instance_id !== service_instance_id) continue;
    const { correlation, payload } = fact.draft;
    if (correlation.task_id === task.entity_id && correlation.action_id === task.value.action_ids[task.value.action_index]
      && correlation.unit_id === unit.unit_id && payload.operation_id === unit.operation_id) return true;
  }
  return false;
}

export function uvControlMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, facts: ReadonlyMap<string, DurableFact>, draft: SimulationBusinessDraft): boolean {
  if (draft.event_type !== JournalEventType.TaskControlCommitted) return true;
  const [change] = draft.changes;
  const { operation: kind } = draft.payload;
  if (kind === TaskCommitOperation.Lock) return taskFaultMatches(entities, facts, draft);
  const task = controlTask(entities, draft, ActionType.Uv);
  if (!task) return true;
  if (task.value.inflight_unit !== null && !hasTaskUnitRegistration(facts, task)) return false;
  if (kind === TaskCommitOperation.Advance || draft.payload.action_result !== null || draft.payload.phase !== null) return false;
  if (!uvControlIdentity(task, draft)) return false;
  return uvOutcome(task, change.replacement, kind);
}
function uvControlIdentity(task: SimulationTaskEntity, draft: Extract<SimulationBusinessDraft, { event_type: JournalEventType.TaskControlCommitted }>) {
  return task.value.started_at !== null && task.value.finished_at === null && managementIdentity(task, draft, task.value.inflight_unit);
}
function uvOutcome(task: SimulationTaskEntity, next: SimulationTaskEntity,
  kind: TaskCommitOperation.Pause | TaskCommitOperation.Resume | TaskCommitOperation.Cancel) {
  const action_id = task.value.action_ids[task.value.action_index], pause_id = next.value.pause?.pause_id;
  if (!action_id || (kind === TaskCommitOperation.Pause && !pause_id)) return false;
  const expected_task_version = task.value.task_version;
  const operation = kind === TaskCommitOperation.Pause ? { kind, expected_task_version, pause_id: pause_id! } : { kind, expected_task_version };
  try {
    const expected = uvControlState(kind, task.value, action_id, next.value.updated_at, operation);
    return uvStateMatches(task, next, expected);
  } catch (error) {
    if (error instanceof LocalTaskTransitionError) return false;
    throw error;
  }
}
function uvStateMatches(task: SimulationTaskEntity, next: SimulationTaskEntity, expected: ReturnType<typeof uvControlState>) {
  const handoff = expected.status === TaskStatus.Succeeded && task.value.action_index + 1 < task.value.plan.move_list.length;
  const progress = handoff ? { action_index: task.value.action_index + 1, progress: null, progress_seq: task.value.progress_seq + 1 } : {};
  if (!controlFieldsMatch(task, next, progress)) return false;
  const { status, finished_at, pause, cancel_intent } = next.value;
  return sameValue({ status, finished_at, pause, cancel_intent }, handoff ? { ...expected, status: TaskStatus.Running, finished_at: null } : expected);
}
