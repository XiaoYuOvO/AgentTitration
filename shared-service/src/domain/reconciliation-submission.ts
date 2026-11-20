import { ReconciliationItemKind, ReconciliationStatus } from "../../../contracts/src/reconciliation-query.js";
import type { ReconciliationCase } from "../../../contracts/src/reconciliation-query.js";
import type { ReconciliationSubmitInput } from "../../../contracts/src/reconciliation-submit.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";

export function checkReconciliationSubmission(current: ReconciliationCase | null, input: ReconciliationSubmitInput): ApiErrorCode | null {
  if (!current || current.reconciliation_id.toLowerCase() !== input.reconciliation_id.toLowerCase()) return ApiErrorCode.NotFound;
  if (current.status !== ReconciliationStatus.Open || current.version !== input.expected_reconciliation_version
    || current.device_state_version !== input.expected_device_state_version) {
    return ApiErrorCode.PreconditionFailed;
  }
  const active = current.tasks.find(({ status }) => status === TaskStatus.Paused);
  if (active?.task_version !== input.expected_task_version) return ApiErrorCode.TaskVersionConflict;
  const remaining = new Set(current.remaining_items.flatMap(item => item.kind === ReconciliationItemKind.HistoricalEffect
    ? [item.operation_id.toLowerCase()] : []));
  for (const observation of input.observations) {
    if (!remaining.delete(observation.operation_id.toLowerCase()) || !observation.note.trim()) return ApiErrorCode.ValidationFailed;
  }
  return null;
}
