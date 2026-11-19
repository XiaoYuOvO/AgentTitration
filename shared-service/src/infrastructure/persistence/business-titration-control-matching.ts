import { ClientPurpose, EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessCommit, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { cancelPausedTitration } from "../../application/tasks/cancel-paused-titration.js";
import { prepareTitrationSegmentControl, titrationActiveSegment } from "../../application/tasks/titration-segment-control.js";
import { idleTitrationWindow, prepareTitrationWindowControl } from "../../application/tasks/titration-window-control.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";
import { hasTaskUnitRegistration } from "./business-uv-control-matching.js";

export function titrationControlMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, facts: ReadonlyMap<string, DurableFact>, draft: SimulationBusinessCommit): boolean {
  if (draft.event_type !== JournalEventType.TaskControlCommitted) return true;
  const [change] = draft.changes, task = entities.get(`task/${change.entity_id}`);
  if (task?.entity_kind !== EntityKind.Task || task.value.plan.move_list[task.value.action_index]?.action !== ActionType.Titrate) return true;
  const { operation: kind } = draft.payload;
  const expected_task_version = task.value.task_version;
  const { purpose, request_id, session_id, operation_id } = draft.correlation;
  if ((purpose !== ClientPurpose.Mcp && purpose !== ClientPurpose.Management) || !request_id || !session_id) return false;
  const identity = { commit_id: draft.commit_id, correlation: { purpose, request_id, session_id, operation_id },
    now_ms: Date.parse(change.replacement.value.updated_at) };
  try {
    const pause_id = change.replacement.value.pause?.pause_id;
    if (kind !== TaskCommitOperation.Cancel && (kind !== TaskCommitOperation.Pause || !pause_id)) return false;
    const operation = kind === TaskCommitOperation.Pause ? { kind, expected_task_version, pause_id: pause_id! } : { kind, expected_task_version };
    if (titrationActiveSegment(task)) {
      return hasTaskUnitRegistration(facts, task) && sameValue(draft, prepareTitrationSegmentControl(task, operation, identity));
    }
    if (idleTitrationWindow(task)) return sameValue(draft, prepareTitrationWindowControl(task, operation, identity));
    return kind === TaskCommitOperation.Cancel && sameValue(draft, cancelPausedTitration(task, expected_task_version, identity));
  } catch { return false; }
}
