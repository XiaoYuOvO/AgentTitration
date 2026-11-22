import { ApiErrorCode, RequestStatus, type ApiError } from "../../../contracts/src/runtime.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import type { TaskControlView } from "../../../contracts/src/task-control.js";
import type { AdmissionExecution } from "../ports/admission.js";

export const error = (code: ApiErrorCode, message: string): ApiError => ({ code, message, details: null });
export function taskView({ value }: SimulationTaskEntity): AdmissionExecution<TaskControlView> {
  const { task_id, task_version, plan_revision, progress_seq, status } = value;
  return { status: RequestStatus.Succeeded, task_id, result: { task_id, task_version, plan_revision, progress_seq, status }, error: null };
}
export class ManagementError extends Error { constructor(readonly failure: ApiError) { super(failure.message); } }
export function requireManagement(condition: boolean, code: ApiErrorCode, message: string): asserts condition {
  if (!condition) throw new ManagementError(error(code, message));
}
export function executionError(task_id: string, status: RequestStatus.Failed | RequestStatus.Unknown, failure: ApiError): AdmissionExecution<TaskControlView> {
  return { status, task_id, result: null, error: failure };
}
