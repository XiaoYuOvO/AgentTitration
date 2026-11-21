import { LocalTaskTransitionError } from "../../application/tasks/actions/local-task-context.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { prepareWaterBoundaryControl, waterControlUnit } from "../../application/tasks/transfer/water-intake-cancel.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";
import { hasTaskUnitRegistration } from "./business-uv-control-matching.js";

export function waterControlMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, facts: ReadonlyMap<string, DurableFact>, draft: SimulationBusinessDraft): boolean {
  if (draft.event_type !== JournalEventType.TaskControlCommitted) return true;
  const [change] = draft.changes, task = entities.get(`task/${change.entity_id}`);
  if (task?.entity_kind !== EntityKind.Task || task.value.plan.move_list[task.value.action_index]?.action !== ActionType.Water) return true;
  const kind = draft.payload.operation, expected_task_version = task.value.task_version;
  if (kind !== TaskCommitOperation.Pause && kind !== TaskCommitOperation.Resume && kind !== TaskCommitOperation.Cancel) return false;
  if (waterControlUnit(task) !== null && !hasTaskUnitRegistration(facts, task)) return false;
  const pause_id = change.replacement.value.pause?.pause_id;
  if (kind === TaskCommitOperation.Pause && pause_id === undefined) return false;
  try {
    const operation = kind === TaskCommitOperation.Pause ? { kind, expected_task_version, pause_id: pause_id! } : { kind, expected_task_version };
    return sameValue(draft, prepareWaterBoundaryControl(task, operation, {
      commit_id: draft.commit_id, correlation: draft.correlation, now_ms: Date.parse(change.replacement.value.updated_at),
    }));
  } catch (error) {
    if (error instanceof LocalTaskTransitionError) return false;
    throw error;
  }
}
