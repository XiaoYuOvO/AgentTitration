import type { DeliveredCleanProgress } from "../../../actions/cleaning/index.js";
import type { PositionIdentityRequest } from "../../primitives/index.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import type { ActiveAddProgress } from "../../../../domain/active-action-progress.js";

export function matchesPostCleanPosition(task: SimulationTaskEntity, request: PositionIdentityRequest<ActionType.Add | ActionType.Dropwise | ActionType.Titrate>,
  progress: ActiveAddProgress | DeliveredCleanProgress) {
  const clean = progress.clean_progress;
  return task.value.task_version === request.expected_task_version && progress.action_id === request.identity.action_id
    && progress.action_index === request.identity.action_index && clean !== null && clean.node_id === request.identity.node_id
    && (clean.stage === CleanStage.Inspect || clean.stage === CleanStage.Lift || clean.stage === CleanStage.Waste || clean.stage === CleanStage.Lower);
}
