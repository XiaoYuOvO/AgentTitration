import { LocalTaskTransitionError } from "../../application/tasks/actions/local-task-context.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { prepareShakeTaskControl } from "../../application/tasks/actions/shake-task-control.js";
import { prepareStandaloneCleanControl } from "../../application/tasks/cleaning/standalone-clean-task-control.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";
import { hasTaskUnitRegistration } from "./business-uv-control-matching.js";

import { prepareAddBoundaryControl } from "../../application/tasks/transfer/add-clean-task-control.js";

import { prepareDropwiseBoundaryControl } from "../../application/tasks/transfer/dropwise-clean-task-control.js";

import { prepareStartupControl } from "../../application/tasks/actions/startup-task-control.js";

const prepareControls = Object.freeze({ [ActionType.Shake]: prepareShakeTaskControl, [ActionType.Clean]: prepareStandaloneCleanControl,
  [ActionType.Add]: prepareAddBoundaryControl, [ActionType.Dropwise]: prepareDropwiseBoundaryControl, [ActionType.Start]: prepareStartupControl });
function hasBoundaryControl(action: ActionType | undefined): action is keyof typeof prepareControls {
  return action !== undefined && Object.hasOwn(prepareControls, action);
}

export function deviceBoundaryControlMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, facts: ReadonlyMap<string, DurableFact>, draft: SimulationBusinessDraft): boolean {
  if (draft.event_type !== JournalEventType.TaskControlCommitted) return true;
  const [change] = draft.changes, task = entities.get(`task/${change.entity_id}`);
  if (task?.entity_kind !== EntityKind.Task) return true;
  const action = task.value.plan.move_list[task.value.action_index]?.action;
  if (!hasBoundaryControl(action)) return true;
  const { operation: kind } = draft.payload, expected_task_version = task.value.task_version;
  if (kind !== TaskCommitOperation.Pause && kind !== TaskCommitOperation.Resume && kind !== TaskCommitOperation.Cancel) return false;
  if (task.value.inflight_unit !== null && !hasTaskUnitRegistration(facts, task)) return false;
  const pause_id = change.replacement.value.pause?.pause_id;
  if (kind === TaskCommitOperation.Pause && !pause_id) return false;
  const { purpose, session_id, request_id, operation_id } = draft.correlation;
  if (!purpose || !session_id || !request_id) return false;
  const operation = kind === TaskCommitOperation.Pause ? { kind, expected_task_version, pause_id: pause_id! } : { kind, expected_task_version };
  try {
    return sameValue(draft, prepareControls[action](task, operation, {
      commit_id: draft.commit_id, correlation: { purpose, session_id, request_id, operation_id }, now_ms: Date.parse(change.replacement.value.updated_at),
    }));
  } catch (error) {
    if (error instanceof LocalTaskTransitionError) return false;
    throw error;
  }
}
