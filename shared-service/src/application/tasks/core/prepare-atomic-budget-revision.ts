import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { TitrationBudgetRevisionDraftSchema } from "../../../../../contracts/src/titration-budget-revision.js";
import type { TitrationBudgetRevisionDraft, TitrationBudgetRevisionInput } from "../../../../../contracts/src/titration-budget-revision.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { VisionReady } from "../../../../../contracts/src/vision-session.js";
import { VisionContextOperation, visionWindowSettlementKey } from "../../../../../contracts/src/vision-window-commit.js";
import type { ResumeVisionWindowDraft } from "../../../../../contracts/src/vision-window-commit.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { TitrationVisionContext, requireVision } from "../../actions/titration-vision-context.js";
import { prepareTitrationBudgetRevision } from "../titration/titration-budget-revision.js";

type Current = Parameters<typeof prepareTitrationBudgetRevision>[0];
export type AtomicBudgetRevisionIdentity = Parameters<typeof prepareTitrationBudgetRevision>[2] & Readonly<{ dose_epoch: string }>;
type AtomicDraft = TitrationBudgetRevisionDraft & Readonly<{ payload: { resume: NonNullable<TitrationBudgetRevisionDraft["payload"]["resume"]> } }>;
const validate = createValidator(TitrationBudgetRevisionDraftSchema);

export function isAtomicBudgetRevision(draft: TitrationBudgetRevisionDraft): draft is AtomicDraft {
  return draft.payload.resume !== undefined;
}
function candidate(current: Current, input: TitrationBudgetRevisionInput, identity: AtomicBudgetRevisionIdentity) {
  const { dose_epoch, ...revision } = identity;
  const draft = prepareTitrationBudgetRevision(current, input, revision), task = draft.changes[0].replacement;
  const { task_version, progress_seq } = current.task.value;
  const preview = { task: { ...task, version: current.task.version, value: {
    ...task.value, task_version, progress_seq, updated_at: current.task.value.updated_at,
  } }, device: current.device };
  return { draft, preview, dose_epoch };
}
export function previewAtomicBudgetRevision(current: Current, input: TitrationBudgetRevisionInput, identity: AtomicBudgetRevisionIdentity): Current {
  return candidate(current, input, identity).preview;
}
export function prepareAtomicBudgetRevision(current: Current, input: TitrationBudgetRevisionInput, identity: AtomicBudgetRevisionIdentity, ready: VisionReady): AtomicDraft {
  const { draft, preview, dose_epoch } = candidate(current, input, identity), context = TitrationVisionContext.create(preview);
  const { binding, camera_ready, model_ready } = ready;
  requireVision(camera_ready && model_ready && sameValue(binding, context.binding(binding.service_instance_id, binding.binding_id, binding.connection_id)));
  const [change] = draft.changes, task = change.replacement;
  const replacement = { ...task, value: { ...task.value, status: TaskStatus.Running, pause: null,
    progress: { ...context.progress, dose_epoch } } };
  const checked = validate({ ...draft, payload: { ...draft.payload, resume: { ready, dose_epoch } }, changes: [{ ...change, replacement }] });
  requireVision(checked.valid && isAtomicBudgetRevision(checked.value));
  return immutableCopy(checked.value);
}
export function projectAtomicBudgetWindow(draft: AtomicDraft): ResumeVisionWindowDraft {
  const { commit_id, correlation, changes, payload } = draft, { ready, dose_epoch } = payload.resume;
  const { binding } = ready;
  return { event_type: JournalEventType.VisionContextCommitted, commit_id, changes,
    correlation: { ...correlation, vision_session_id: binding.vision_session_id }, input_event_ids: [commit_id],
    settlement_keys: [visionWindowSettlementKey(binding.binding_id)],
    payload: { operation: VisionContextOperation.ResumeWindow, action_result: null, binding, ready_event_id: commit_id, dose_epoch, now_ms: payload.now_ms,
      input: { task_id: binding.task_id, expected_task_version: binding.task_version, expected_plan_revision: binding.plan_revision, pause_id: payload.new_pause_id } } };
}
