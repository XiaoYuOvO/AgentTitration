import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { SavedVisionReady } from "../../../../contracts/src/vision-ready-observation.js";
import { ResumeVisionWindowCommitSchema, ResumeVisionWindowIdentitySchema, VisionContextOperation, visionWindowSettlementKey } from "../../../../contracts/src/vision-window-commit.js";
import type { ResumeVisionWindowCommit, ResumeVisionWindowIdentity, VisionWindowCommit } from "../../../../contracts/src/vision-window-commit.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { TitrationVisionContext, requireVision, TitrationVisionErrorCode as Code } from "../actions/titration-vision-context.js";
import type { TitrationVisionInput } from "../actions/titration-vision-context.js";
import { nextTitrationIntakeVersion as next, titrationIntakeTimestamp } from "./titration-intake-context.js";

const validIdentity = createValidator(ResumeVisionWindowIdentitySchema), validCommit = createValidator(ResumeVisionWindowCommitSchema);
export function isResumeVisionWindow(draft: VisionWindowCommit): draft is ResumeVisionWindowCommit {
  return draft.payload.operation === VisionContextOperation.ResumeWindow;
}
export function savedResumeWindowIdentity({ commit_id, correlation, payload }: ResumeVisionWindowCommit): ResumeVisionWindowIdentity {
  const { operation_id, purpose, session_id, request_id } = correlation;
  const { input, dose_epoch, now_ms } = payload;
  return { commit_id, operation_id, purpose, session_id, request_id, input, dose_epoch, now_ms };
}
export function prepareTitrationResumeWindow(current: TitrationVisionInput, saved: SavedVisionReady, identity: ResumeVisionWindowIdentity): ResumeVisionWindowCommit {
  requireVision(validIdentity(identity).valid, Code.InvalidInput);
  const { commit_id, operation_id, purpose, session_id, request_id, input, dose_epoch, now_ms } = identity;
  const context = TitrationVisionContext.create(current), { task, progress } = context;
  const { status, pause, task_version, plan_revision, progress_seq } = task.value;
  requireVision(status === TaskStatus.Paused && pause?.pause_id === input.pause_id && task.entity_id === input.task_id
    && task_version === input.expected_task_version && plan_revision === input.expected_plan_revision);
  const { binding, camera_ready, model_ready } = saved.ready;
  requireVision(camera_ready && model_ready && sameValue(binding, context.binding(binding.service_instance_id, binding.binding_id, binding.connection_id)));
  const replacement = { ...task, version: next(task.version), value: { ...task.value, status: TaskStatus.Running, pause: null,
    task_version: next(task_version), progress_seq: next(progress_seq), updated_at: titrationIntakeTimestamp(task, now_ms),
    progress: { ...progress, node_index: next(progress.node_index), dose_epoch } } };
  const ready_event_id = saved.receipt.event_id;
  const checked = validCommit({ event_type: JournalEventType.VisionContextCommitted, commit_id,
    correlation: { purpose, session_id, request_id, task_id: task.entity_id, action_id: binding.action_id, vision_session_id: binding.vision_session_id, operation_id },
    payload: { operation: VisionContextOperation.ResumeWindow, action_result: null, input, binding, ready_event_id, dose_epoch, now_ms },
    input_event_ids: [ready_event_id], settlement_keys: [visionWindowSettlementKey(binding.binding_id)],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version, replacement }] });
  requireVision(checked.valid, Code.InvalidInput);
  return immutableCopy(checked.value);
}
