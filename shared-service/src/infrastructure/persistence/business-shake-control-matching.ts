import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { shakeBoundary } from "../../application/tasks/actions/shake-task-control.js";
import { boundaryResumeReady } from "../../application/tasks/core/boundary-resume.js";
import { startupBoundary } from "../../application/tasks/actions/startup-task-control.js";
import { standaloneCleanBoundary } from "../../application/tasks/cleaning/standalone-clean-task-control.js";
import { manualBoundaryPause, type DeviceBoundary } from "../../application/tasks/core/device-boundary-task-control.js";
import { addBoundary } from "../../application/tasks/transfer/add-clean-task-control.js";
import { dropwiseBoundary } from "../../application/tasks/transfer/dropwise-clean-task-control.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";
import { controlFieldsMatch, managementIdentity } from "./business-task-control-fields.js";
import { hasTaskUnitRegistration } from "./business-uv-control-matching.js";

const boundaries = new Map<ActionType, DeviceBoundary>([shakeBoundary, startupBoundary, standaloneCleanBoundary, addBoundary, dropwiseBoundary]
  .map(boundary => [boundary.action, boundary]));
type Control = Extract<SimulationBusinessDraft, { event_type: JournalEventType.TaskControlCommitted }>;

function recordedPause(draft: Control, status: TaskStatus): boolean {
  const { pause } = draft.changes[0].replacement.value;
  if (status !== TaskStatus.Paused && status !== TaskStatus.Pausing) return pause === null;
  return pause !== null && draft.correlation.action_id !== undefined
    && sameValue(pause, manualBoundaryPause(pause.pause_id, draft.correlation.action_id));
}

function transitionMatches(task: SimulationTaskEntity, draft: Control, scope: DeviceBoundary, active: boolean): boolean {
  const kind = draft.payload.operation, status = draft.changes[0].replacement.value.status;
  if (kind === TaskCommitOperation.Resume) return status === TaskStatus.Running && scope.paused(task);
  const idle = scope.idle?.(task) === true;
  if (kind === TaskCommitOperation.Pause) return boundaryStatusMatches(status, idle, TaskStatus.Paused, active, TaskStatus.Pausing);
  if (kind !== TaskCommitOperation.Cancel) return false;
  return boundaryStatusMatches(status, idle || scope.paused(task), TaskStatus.Cancelled, active, TaskStatus.Cancelling);
}

function boundaryStatusMatches(status: TaskStatus, settled: boolean, completed: TaskStatus, active: boolean, pending: TaskStatus): boolean {
  return settled ? status === completed : active && status === pending;
}
function cancellationFieldsMatch(next: SimulationTaskEntity["value"]): boolean {
  const cancelled = next.status === TaskStatus.Cancelled;
  return next.cancel_intent === (cancelled || next.status === TaskStatus.Cancelling) && next.finished_at === (cancelled ? next.updated_at : null);
}
export function controlOutcome(task: SimulationTaskEntity, draft: Control, scope: DeviceBoundary): boolean {
  if (draft.payload.phase !== null || draft.payload.action_result !== null) return false;
  const next = draft.changes[0].replacement;
  const unit = scope.unit(task), active = unit !== null && task.value.status === TaskStatus.Running;
  return managementIdentity(task, draft, unit) && transitionMatches(task, draft, scope, active)
    && recordedPause(draft, next.value.status) && cancellationFieldsMatch(next.value) && controlFieldsMatch(task, next);
}

export function deviceBoundaryControlMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, facts: ReadonlyMap<string, DurableFact>, draft: SimulationBusinessDraft): boolean {
  if (draft.event_type !== JournalEventType.TaskControlCommitted) return true;
  const task = entities.get(`task/${draft.changes[0].entity_id}`);
  if (task?.entity_kind !== EntityKind.Task) return true;
  const action = task.value.plan.move_list[task.value.action_index], scope = action && boundaries.get(action.action);
  if (!scope) return true;
  if (!controlAvailable(task, facts)) return false;
  if (draft.payload.operation === TaskCommitOperation.Resume && !boundaryResumeReady(task, () =>
    [...entities.values()].find(entity => entity.entity_kind === EntityKind.Device)?.value)) return false;
  return controlOutcome(task, draft, scope);
}

function controlAvailable(task: SimulationTaskEntity, facts: ReadonlyMap<string, DurableFact>): boolean {
  return !task.value.cancel_intent && task.value.finished_at === null
    && (task.value.inflight_unit === null || hasTaskUnitRegistration(facts, task));
}
