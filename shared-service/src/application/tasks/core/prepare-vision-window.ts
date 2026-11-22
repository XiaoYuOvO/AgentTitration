import { versionIncrement } from "../../../domain/numeric.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { SavedVisionReady } from "../../../../../contracts/src/vision-ready-observation.js";
import { VisionContextOperation, InitialVisionWindowDraftSchema, visionWindowSettlementKey } from "../../../../../contracts/src/vision-window-commit.js";
import type { InitialVisionWindowDraft, VisionWindowIdentity } from "../../../../../contracts/src/vision-window-commit.js";
import { sameVisionScope } from "../../../domain/vision-binding.js";
import { immutableCopy } from "../../../domain/collections.js";
import { TitrationVisionContext, TitrationVisionErrorCode as Code, requireVision } from "../../actions/titration-vision-context.js";
import type { TitrationVisionInput } from "../../actions/titration-vision-context.js";

const validCommit = createValidator(InitialVisionWindowDraftSchema);
const next = versionIncrement(valid => requireVision(valid, Code.InvalidInput));
export function initialReadinessMatches(ready: SavedVisionReady["ready"], binding: SavedVisionReady["ready"]["binding"]): boolean {
  const origin = ready.binding;
  return ready.camera_ready && ready.model_ready && sameVisionScope(binding, origin) && origin.task_version <= binding.task_version
    && (origin.task_version === binding.task_version ? origin.progress_seq === binding.progress_seq && origin.device_version === binding.device_version
      : origin.progress_seq < binding.progress_seq && origin.device_version < binding.device_version);
}
export function prepareVisionWindowCommit(input: TitrationVisionInput, saved: SavedVisionReady, identity: VisionWindowIdentity): InitialVisionWindowDraft {
  requireVision(input.task.value.status === TaskStatus.Running);
  const context = TitrationVisionContext.create(input), ready = saved.ready, origin = ready.binding;
  const binding = context.binding(origin.service_instance_id, origin.binding_id, origin.connection_id);
  requireVision(initialReadinessMatches(ready, binding), Code.InvalidState);
  const date = new Date(Math.max(identity.now_ms, Date.parse(context.task.value.updated_at))); requireVision(Number.isFinite(date.getTime()), Code.InvalidInput);
  const task = context.task, replacement = { ...task, version: next(task.version), value: { ...task.value,
    task_version: next(task.value.task_version), progress_seq: next(task.value.progress_seq), updated_at: date.toISOString(),
    progress: { ...context.progress, node_index: next(context.progress.node_index), dose_epoch: identity.dose_epoch } } };
  const checked = validCommit({ event_type: JournalEventType.VisionContextCommitted, commit_id: identity.commit_id,
    correlation: { task_id: task.entity_id, action_id: binding.action_id, vision_session_id: binding.vision_session_id, operation_id: identity.operation_id },
    payload: { operation: VisionContextOperation.OpenWindow, action_result: null, binding, ready_event_id: saved.receipt.event_id,
      dose_epoch: identity.dose_epoch, now_ms: identity.now_ms }, input_event_ids: [saved.receipt.event_id],
    settlement_keys: [visionWindowSettlementKey(binding.binding_id)], changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id,
      expected_version: task.version, replacement }] });
  requireVision(checked.valid, Code.InvalidInput); return immutableCopy(checked.value);
}
