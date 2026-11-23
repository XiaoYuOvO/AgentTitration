import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { ActionIdentity } from "../../../actions/core/index.js";
import { AddStage } from "../../../../../../contracts/src/action-progress.js";
import type { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";

type AddCleanRequest = Readonly<{ expected_task_version: number; identity: ActionIdentity<ActionType.Add> }>;

export function matchesAddPostCleanStage(task: SimulationTaskEntity, request: AddCleanRequest, stage: CleanStage): boolean {
  const progress = task.value.progress;
  if (progress?.action !== ActionType.Add || progress.completed || progress.stage !== AddStage.PostClean) return false;
  const clean = progress.clean_progress, { identity } = request;
  return task.value.task_version === request.expected_task_version && progress.action_id === identity.action_id
    && progress.action_index === identity.action_index && clean?.stage === stage && clean.node_id === identity.node_id;
}
