import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessCommit, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { cancelPausedTitration } from "../../application/tasks/cancel-paused-titration.js";
import { sameValue } from "../../domain/collections.js";

export function titrationControlMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, draft: SimulationBusinessCommit): boolean {
  if (draft.event_type !== JournalEventType.TaskControlCommitted) return true;
  const [change] = draft.changes, task = entities.get(`task/${change.entity_id}`);
  if (task?.entity_kind !== EntityKind.Task || task.value.plan.move_list[task.value.action_index]?.action !== ActionType.Titrate) return true;
  if (draft.payload.operation !== TaskCommitOperation.Cancel) return false;
  try {
    return sameValue(draft, cancelPausedTitration(task, task.value.task_version, {
      commit_id: draft.commit_id, correlation: draft.correlation, now_ms: Date.parse(change.replacement.value.updated_at),
    }));
  } catch { return false; }
}
