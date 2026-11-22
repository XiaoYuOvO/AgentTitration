import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { PauseReason, TaskAllowedOperation, TaskRequirementKind, TaskStatus } from "../../../../contracts/src/task-state.js";
import type { TitrationBudgetRevisionDraft } from "../../../../contracts/src/titration-budget-revision.js";
import { TitrationVisionContext } from "../../application/actions/titration-vision-context.js";
import { pausedTitration, revisedVolume } from "../../application/tasks/titration/titration-budget-revision.js";
import { sameValue } from "../../domain/collections.js";

function resumeBindingMatches(task: SimulationTaskEntity, device: SimulationDeviceEntity, resume: NonNullable<TitrationBudgetRevisionDraft["payload"]["resume"]>): boolean {
  const { binding, camera_ready, model_ready } = resume.ready;
  const vision = TitrationVisionContext.create({ task, device });
  return camera_ready && model_ready && sameValue(binding, vision.binding(binding.service_instance_id, binding.binding_id, binding.connection_id));
}
function declaredVolumesMatch(draft: TitrationBudgetRevisionDraft, volume: ReturnType<typeof revisedVolume>): boolean {
  return draft.payload.declared_current_nl === volume.declared_current_nl && draft.payload.additional_budget_nl === volume.additional_budget_nl;
}
export function matchesBudgetChanges(task: SimulationTaskEntity, device: SimulationDeviceEntity, draft: TitrationBudgetRevisionDraft): boolean {
  const { input, now_ms, new_pause_id, resume } = draft.payload;
  if (!input.reason.trim() || !input.authorization_source.trim()) return false;
  const context = pausedTitration({ task, device }, input, { ...draft.correlation, now_ms, new_pause_id, commit_id: draft.commit_id });
  const volume = revisedVolume(task, input, context), prior = task.value, next = draft.changes[0].replacement.value;
  if (!declaredVolumesMatch(draft, volume) || draft.correlation.action_id !== context.progress.action_id) return false;
  const plan_revision = prior.plan_revision + 1, { progress } = context;
  const budgets = prior.budgets.map(entry => entry === volume.budget ? { ...entry, budget_nl: volume.total } : entry);
  const pause = { pause_id: new_pause_id, action_id: progress.action_id, locked: false, reason: PauseReason.ManualPause, reconciliation_id: null,
    allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.Resume],
    required_items: [{ kind: TaskRequirementKind.VisionReady, vision_session_id: progress.vision_session_id }] } as const;
  const revision: typeof progress = { ...progress, plan_revision, budget_nl: volume.total, final_review: null, stage: TitrationStage.Vision, node_index: progress.node_index + 1 };
  if (resume) {
    const preview = { ...task, value: { ...prior, budgets, plan_revision, pause, progress: revision } };
    if (!resumeBindingMatches(preview, device, resume)) return false;
  }
  return sameValue(next, { ...prior, task_version: prior.task_version + 1, progress_seq: prior.progress_seq + 1, updated_at: new Date(now_ms).toISOString(),
    plan_revision, budgets, progress: resume ? { ...revision, dose_epoch: resume.dose_epoch } : revision, pause: resume ? null : pause,
    status: resume ? TaskStatus.Running : TaskStatus.Paused });
}
