import { DropwiseStage, TitrationStage, type ActionProgress } from "../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { ActionIdentity } from "./action-command.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { TitrationConclusion } from "../../../../contracts/src/titration-progress.js";
import type { ActiveDropwiseProgress, ActiveTitrationProgress } from "../../domain/active-action-progress.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DropwiseDeliveredContext } from "../tasks/transfer/dropwise-delivered-context.js";
import { requireDropwiseIntake as check } from "../tasks/transfer/dropwise-intake-context.js";

export type DeliveredCleanProgress = ActiveDropwiseProgress | ActiveTitrationProgress;
export function isDeliveredCleanProgress(progress: ActionProgress | null | undefined,
  identity?: ActionIdentity<ActionType.Dropwise | ActionType.Titrate>): progress is DeliveredCleanProgress {
  return progress !== null && progress !== undefined && !progress.completed && (
    (progress.action === ActionType.Dropwise && progress.stage === DropwiseStage.PostClean)
    || (progress.action === ActionType.Titrate && progress.stage === TitrationStage.PostClean
      && (!identity || ("vision_session_id" in identity && identity.vision_session_id === progress.vision_session_id))));
}
function titrationHasSettledEndpoint(progress: ActiveTitrationProgress): boolean {
  return progress.endpoint?.conclusion === TitrationConclusion.Completed && progress.endpoint.vision_session_id === progress.vision_session_id
    && progress.endpoint.plan_revision === progress.plan_revision && !progress.transfer_progress && !progress.pending_unit_id
    && !progress.active_segment && !progress.dose_epoch && progress.reserved_steps === "0";
}
export function deliveredCleanContext(input: SimulationTaskEntity, fixed?: ValidatedTaskDefinition) {
  if (input.value.progress?.action === ActionType.Dropwise) return DropwiseDeliveredContext.create(input, fixed);
  const captured = ValidatedTaskDefinition.capture(input, fixed); check(captured !== undefined);
  const { task, definition } = captured, { progress, action_index, pause, cancel_intent, inflight_unit, status } = task.value;
  const action = definition.plan.move_list[action_index];
  check(status === TaskStatus.Running && !pause && !cancel_intent && !inflight_unit && action?.action === ActionType.Titrate
    && isDeliveredCleanProgress(progress) && progress.action === ActionType.Titrate && progress.action_index === action_index
    && progress.action_id === task.value.action_ids[action_index] && progress.plan_revision === task.value.plan_revision
    && titrationHasSettledEndpoint(progress)
    && task.value.budgets.some(b => b.action_id === progress.action_id && b.action_index === action_index && b.used_steps === progress.used_steps && b.reserved_steps === "0"));
  return { task, definition, action, actionProgress: progress };
}
