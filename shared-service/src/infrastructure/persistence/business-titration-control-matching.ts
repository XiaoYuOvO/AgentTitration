import { LocalTaskTransitionError } from "../../application/tasks/actions/local-task-context.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { pausedForTitrationReadiness, prepareTitrationReadinessControl } from "../../application/tasks/titration/titration-readiness-control.js";
import { ClientPurpose, EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { cancelPausedTitration } from "../../application/tasks/core/cancel-paused-titration.js";
import { titrationTransferControl, prepareTitrationSegmentControl, titrationActiveSegment } from "../../application/tasks/titration/titration-segment-control.js";
import { idleTitrationWindow, prepareTitrationWindowControl } from "../../application/tasks/titration/titration-window-control.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";
import { hasTaskUnitRegistration } from "./business-uv-control-matching.js";

export function titrationControlMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, facts: ReadonlyMap<string, DurableFact>, draft: SimulationBusinessDraft): boolean {
  if (draft.event_type !== JournalEventType.TaskControlCommitted) return true;
  const [change] = draft.changes, task = entities.get(`task/${change.entity_id}`);
  if (task?.entity_kind !== EntityKind.Task || task.value.plan.move_list[task.value.action_index]?.action !== ActionType.Titrate) return true;
  const readiness = readinessMatches(task, draft);
  if (readiness !== null) return readiness;
  const { purpose, request_id, session_id, operation_id } = draft.correlation;
  if ((purpose !== ClientPurpose.Mcp && purpose !== ClientPurpose.Management) || !request_id || !session_id) return false;
  const operation = readOperation(draft, task.value.task_version);
  if (!operation || (task.value.inflight_unit !== null && !hasTaskUnitRegistration(facts, task))) return false;
  const identity = { commit_id: draft.commit_id, correlation: { purpose, request_id, session_id, operation_id },
    now_ms: Date.parse(change.replacement.value.updated_at) };
  try { return sameValue(draft, reconstructControl(task, operation, identity)); }
  catch (error) {
    if (error instanceof LocalTaskTransitionError) return false;
    throw error;
  }
}

type Control = Extract<SimulationBusinessDraft, { event_type: JournalEventType.TaskControlCommitted }>;
type Operation = Parameters<typeof prepareTitrationSegmentControl>[1];
type Identity = Parameters<typeof prepareTitrationSegmentControl>[2];

function readinessMatches(task: SimulationTaskEntity, draft: Control): boolean | null {
  const [change] = draft.changes;
  const { pause } = change.replacement.value;
  if ((draft.payload.operation === TaskCommitOperation.Resume && pausedForTitrationReadiness(task)) ||
    (draft.payload.operation === TaskCommitOperation.Pause && pause && (pause.reason === PauseReason.VisionTimeout || pause.reason === PauseReason.VisionUnavailable))) {
    if (!draft.correlation.operation_id) return false;
    const failure = pause && (pause.reason === PauseReason.VisionTimeout || pause.reason === PauseReason.VisionUnavailable)
      ? { reason: pause.reason, pause_id: pause.pause_id } : null;
    return sameValue(draft, prepareTitrationReadinessControl(task, failure, { commit_id: draft.commit_id,
      correlation: { ...draft.correlation, operation_id: draft.correlation.operation_id }, now_ms: Date.parse(change.replacement.value.updated_at) }));
  }
  return null;
}

function readOperation(draft: Control, expected_task_version: number): Operation | null {
  const { operation: kind } = draft.payload;
  if (kind === TaskCommitOperation.Pause) {
    const pause_id = draft.changes[0].replacement.value.pause?.pause_id;
    return pause_id ? { kind, expected_task_version, pause_id } : null;
  }
  return kind === TaskCommitOperation.Cancel || kind === TaskCommitOperation.Resume ? { kind, expected_task_version } : null;
}

function reconstructControl(task: SimulationTaskEntity, operation: Operation, identity: Identity) {
  const transferControl = titrationTransferControl(task);
  if (transferControl) return transferControl(task, operation, identity);
  if (operation.kind === TaskCommitOperation.Resume) return null;
  if (titrationActiveSegment(task)) return prepareTitrationSegmentControl(task, operation, identity);
  if (idleTitrationWindow(task)) return prepareTitrationWindowControl(task, operation, identity);
  return operation.kind === TaskCommitOperation.Cancel ? cancelPausedTitration(task, operation.expected_task_version, identity) : null;
}
