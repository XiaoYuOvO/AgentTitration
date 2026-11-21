import { randomUUID } from "node:crypto";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { initialTitrationProgress } from "../../src/application/actions/titration-inspection-context.js";
import type { TitrationInspectionCommitIdentity } from "../../src/application/tasks/titration/titration-inspection-commit.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createAddInspectionStore } from "./add-inspection.js";
import { createTitrationInspectionInput } from "./titration-inspection.js";

export function titrationInspectionCommitIdentity(): TitrationInspectionCommitIdentity {
  return { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: randomUUID(), vision_session_id: randomUUID(),
    pause_id: randomUUID(), correlation: { request_id: randomUUID() } };
}
export function runningTitrationInspectionInput(input: ActionContext, identity: TitrationInspectionCommitIdentity): ActionContext {
  const definition = ValidatedTaskDefinition.create(input.task), value = input.task.value, action_id = value.action_ids[value.action_index];
  if (!definition || !action_id) throw new Error("Fixed titration required.");
  const progress = initialTitrationProgress(definition, { action_id, action_index: value.action_index, node_id: identity.parent_node_id,
    vision_session_id: identity.vision_session_id }, value.plan_revision);
  return { ...input, task: { ...input.task, value: { ...value, status: TaskStatus.Running, started_at: value.created_at, progress } } };
}
export function createTitrationInspectionStore(input = createTitrationInspectionInput()) {
  return createAddInspectionStore(input);
}
