import { ClientPurpose } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { PauseReason, TaskAllowedOperation, TaskRequirementKind, TaskStatus } from "../../../../contracts/src/task-state.js";
import { pausedTitrationCancellationAction } from "../../application/tasks/core/cancel-paused-titration.js";
import { pendingTitrationReadiness, pausedForTitrationReadiness } from "../../application/tasks/titration/titration-readiness-control.js";
import { titrationActiveSegment, titrationSegmentBoundary, titrationTransferBoundary } from "../../application/tasks/titration/titration-segment-control.js";
import { idleTitrationWindow } from "../../application/tasks/titration/titration-window-control.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";
import { controlOutcome } from "./business-shake-control-matching.js";
import { controlFieldsMatch, controlTask, managementIdentity } from "./business-task-control-fields.js";
import { hasTaskUnitRegistration } from "./business-uv-control-matching.js";

type Control = Extract<SimulationBusinessDraft, { event_type: JournalEventType.TaskControlCommitted }>;
type VisionReason = PauseReason.VisionTimeout | PauseReason.VisionUnavailable | PauseReason.ManualPause;
function visionPauseMatches(draft: Control, action_id: string, vision_session_id: string, reason: VisionReason) {
  const { pause } = draft.changes[0].replacement.value;
  return pause !== null && sameValue(pause, { pause_id: pause.pause_id, reason, action_id, locked: false, reconciliation_id: null,
    allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel], required_items: [{ kind: TaskRequirementKind.VisionReady, vision_session_id }] });
}
function closedControlState(next: SimulationTaskEntity, status: TaskStatus) {
  const cancelled = status === TaskStatus.Cancelled, { value } = next;
  if (value.status !== status || value.cancel_intent !== cancelled || value.finished_at !== (cancelled ? value.updated_at : null)) return false;
  return status === TaskStatus.Paused || value.pause === null;
}
function isVisionFailure(reason: PauseReason | undefined): reason is PauseReason.VisionUnavailable | PauseReason.VisionTimeout {
  return reason === PauseReason.VisionUnavailable || reason === PauseReason.VisionTimeout;
}
function isReadinessResume(task: SimulationTaskEntity, operation: TaskCommitOperation) {
  return operation === TaskCommitOperation.Resume && pausedForTitrationReadiness(task);
}
function readinessMatches(task: SimulationTaskEntity, draft: Control): boolean | null {
  const { operation } = draft.payload, next = draft.changes[0].replacement, reason = next.value.pause?.reason;
  const resume = isReadinessResume(task, operation);
  const pause = operation === TaskCommitOperation.Pause && isVisionFailure(reason);
  if (!resume && !pause) return null;
  const progress = pendingTitrationReadiness(task);
  if (!progress || !readinessIdentity(task, draft, progress.action_id)) return false;
  if (!controlFieldsMatch(task, next, { progress_seq: task.value.progress_seq + 1 })) return false;
  if (resume) return closedControlState(next, TaskStatus.Running);
  return pause && readinessPauseMatches(task, draft, progress, reason);
}
function readinessIdentity(task: SimulationTaskEntity, draft: Control, action_id: string) {
  return draft.correlation.task_id === task.entity_id && draft.correlation.action_id === action_id;
}
function readinessPauseMatches(task: SimulationTaskEntity, draft: Control, progress: NonNullable<ReturnType<typeof pendingTitrationReadiness>>, reason: VisionReason) {
  return task.value.status === TaskStatus.Running && task.value.pause === null && closedControlState(draft.changes[0].replacement, TaskStatus.Paused)
    && visionPauseMatches(draft, progress.action_id, progress.vision_session_id, reason);
}
function windowMatches(task: SimulationTaskEntity, draft: Control, progress: NonNullable<ReturnType<typeof idleTitrationWindow>>) {
  const kind = draft.payload.operation, next = draft.changes[0].replacement;
  if (kind !== TaskCommitOperation.Pause && kind !== TaskCommitOperation.Cancel) return false;
  if (progress.action_id !== task.value.action_ids[task.value.action_index] || !managementIdentity(task, draft, null)) return false;
  if (!controlFieldsMatch(task, next, { progress: { ...progress, dose_epoch: null }, progress_seq: task.value.progress_seq + 1 })) return false;
  if (kind === TaskCommitOperation.Cancel) return closedControlState(next, TaskStatus.Cancelled);
  return closedControlState(next, TaskStatus.Paused) && visionPauseMatches(draft, progress.action_id, progress.vision_session_id, PauseReason.ManualPause);
}
function cancelPausedMatches(task: SimulationTaskEntity, draft: Control) {
  if (draft.payload.operation !== TaskCommitOperation.Cancel || !managementIdentity(task, draft, null)) return false;
  if (pausedTitrationCancellationAction(task) !== draft.correlation.action_id) return false;
  const next = draft.changes[0].replacement;
  return controlFieldsMatch(task, next) && closedControlState(next, TaskStatus.Cancelled);
}
function managedControlMatches(task: SimulationTaskEntity, draft: Control) {
  const { purpose } = draft.correlation;
  if (purpose !== ClientPurpose.Management && purpose !== ClientPurpose.Mcp) return false;
  const scope = titrationTransferBoundary(task)?.scope ?? (titrationActiveSegment(task) && titrationSegmentBoundary);
  if (scope) return !task.value.cancel_intent && task.value.finished_at === null && controlOutcome(task, draft, scope);
  const window = idleTitrationWindow(task);
  return window ? windowMatches(task, draft, window) : cancelPausedMatches(task, draft);
}
export function titrationControlMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, facts: ReadonlyMap<string, DurableFact>, draft: SimulationBusinessDraft): boolean {
  if (draft.event_type !== JournalEventType.TaskControlCommitted) return true;
  const task = controlTask(entities, draft, ActionType.Titrate);
  if (!task) return true;
  if (draft.payload.phase !== null || draft.payload.action_result !== null) return false;
  const readiness = readinessMatches(task, draft);
  if (readiness !== null) return readiness;
  if (task.value.inflight_unit !== null && !hasTaskUnitRegistration(facts, task)) return false;
  return managedControlMatches(task, draft);
}
