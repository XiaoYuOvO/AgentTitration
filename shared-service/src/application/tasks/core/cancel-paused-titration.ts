import { ClientPurpose } from "../../../../../contracts/src/common.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../../contracts/src/task-commit.js";
import type { TaskBusinessDraft } from "../../../../../contracts/src/task-commit.js";
import { TaskAllowedOperation, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { immutableCopy } from "../../../domain/collections.js";
import { checkLocal, LocalTaskTransitionErrorCode as Code, validLocalTime } from "../actions/local-task-context.js";
import { nextTitrationIntakeVersion as next } from "../titration/titration-intake-context.js";

type Identity = Readonly<{ commit_id: string; correlation: Correlation & { operation_id: string }; now_ms: number }>;

function permitsCancellation({ value }: SimulationTaskEntity) {
  const { status, pause, inflight_unit, cancel_intent } = value;
  return status === TaskStatus.Paused && pause !== null && !pause.locked && pause.reconciliation_id === null
    && !cancel_intent && inflight_unit === null && pause.allowed_operations.some(operation => operation === TaskAllowedOperation.Cancel);
}
function pausedProgress({ value: { progress, pause } }: SimulationTaskEntity) {
  return progress?.action === ActionType.Titrate && !progress.completed && pause?.action_id === progress.action_id ? progress : null;
}
export function pausedTitrationCancellationAction(task: SimulationTaskEntity) {
  const progress = pausedProgress(task);
  if (!permitsCancellation(task) || !progress) return null;
  if (progress.dose_epoch !== null || progress.active_segment !== null || progress.pending_unit_id !== null || progress.reserved_steps !== "0") return null;
  if (!task.value.budgets.every(budget => budget.reserved_steps === "0")) return null;
  return progress.action_id;
}

export function cancelPausedTitration(task: SimulationTaskEntity, expected_task_version: number, identity: Identity):
  Extract<TaskBusinessDraft, { event_type: JournalEventType.TaskControlCommitted }> {
  const { value } = task, { correlation, commit_id, now_ms } = identity;
  checkLocal(value.task_version === expected_task_version, Code.VersionConflict);
  const action_id = pausedTitrationCancellationAction(task); checkLocal(action_id !== null, Code.InvalidState);
  const { purpose, request_id, session_id, operation_id } = correlation;
  checkLocal((purpose === ClientPurpose.Management || purpose === ClientPurpose.Mcp) && request_id !== undefined && session_id !== undefined, Code.InvalidOperation);
  checkLocal(validLocalTime(now_ms) && Date.parse(value.updated_at) <= now_ms, Code.InvalidTime);
  const now = new Date(now_ms).toISOString();
  return immutableCopy({ event_type: JournalEventType.TaskControlCommitted, commit_id,
    correlation: { task_id: task.entity_id, action_id, purpose, request_id, session_id, operation_id },
    payload: { operation: TaskCommitOperation.Cancel, phase: null, action_result: null }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version,
      replacement: { ...task, version: next(task.version), value: { ...value, status: TaskStatus.Cancelled,
        task_version: next(value.task_version), cancel_intent: true, pause: null, updated_at: now, finished_at: now } } }],
  });
}
