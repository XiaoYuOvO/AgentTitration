import { ClientPurpose, EntityKind } from "../../../../contracts/src/common.js";
import type { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { SimulationBusinessDraft } from "../../../../contracts/src/simulation-commit.js";
import { validLocalTime } from "../../application/tasks/actions/local-task-context.js";
import type { SimulationTask, SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { sameValue } from "../../domain/collections.js";

type Control = Extract<SimulationBusinessDraft, { event_type: JournalEventType.TaskControlCommitted }>;

export function controlTask(entities: ReadonlyMap<string, SimulationBusinessEntity>, draft: Control, action: ActionType) {
  const task = entities.get(`task/${draft.changes[0].entity_id}`);
  if (task?.entity_kind !== EntityKind.Task || task.value.plan.move_list[task.value.action_index]?.action !== action) return undefined;
  return task;
}

export function managementIdentity(task: SimulationTaskEntity, draft: Control, unit: { unit_id: string } | null): boolean {
  const { purpose, session_id, request_id, operation_id } = draft.correlation;
  const action_id = task.value.action_ids[task.value.action_index];
  if (purpose !== ClientPurpose.Management && purpose !== ClientPurpose.Mcp) return false;
  return Boolean(session_id && request_id && action_id) && sameValue(draft.correlation,
    { purpose, session_id, request_id, operation_id, task_id: task.entity_id, action_id, ...(unit && { unit_id: unit.unit_id }) });
}

type ControlProgress = Partial<Pick<SimulationTask, "action_index" | "progress" | "progress_seq">>;

function businessFields(value: SimulationTask) {
  const { status, pause, cancel_intent, finished_at, updated_at, task_version, ...fields } = value;
  return fields;
}

export function controlFieldsMatch(task: SimulationTaskEntity, replacement: SimulationTaskEntity, progress: ControlProgress = {}): boolean {
  const current = task.value, after = replacement.value, now = Date.parse(after.updated_at);
  if (task.entity_id !== replacement.entity_id || replacement.version !== task.version + 1 || after.task_version !== current.task_version + 1) return false;
  if (!validLocalTime(now) || now < Date.parse(current.updated_at) || new Date(now).toISOString() !== after.updated_at) return false;
  return sameValue({ ...businessFields(current), ...progress }, businessFields(after));
}
