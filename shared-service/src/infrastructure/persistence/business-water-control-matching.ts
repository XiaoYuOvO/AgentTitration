import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessCommit, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { prepareWaterIntakeCancel } from "../../application/tasks/water-intake-cancel.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";
import { hasTaskUnitRegistration } from "./business-uv-control-matching.js";

export function waterControlMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, facts: ReadonlyMap<string, DurableFact>, draft: SimulationBusinessCommit): boolean {
  if (draft.event_type !== JournalEventType.TaskControlCommitted) return true;
  const [change] = draft.changes, task = entities.get(`task/${change.entity_id}`);
  if (task?.entity_kind !== EntityKind.Task || task.value.plan.move_list[task.value.action_index]?.action !== ActionType.Water) return true;
  if (draft.payload.operation !== TaskCommitOperation.Cancel || !hasTaskUnitRegistration(facts, task)) return false;
  try {
    return sameValue(draft, prepareWaterIntakeCancel(task, task.value.task_version, {
      commit_id: draft.commit_id, correlation: draft.correlation, now_ms: Date.parse(change.replacement.value.updated_at),
    }));
  } catch { return false; }
}
