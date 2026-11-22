import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { MotionMode } from "../../../../../contracts/src/device-results.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { PhysicalBasis, StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { PauseReason, TaskRequirementKind, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { TitrationLifecycleOperation, TitrationVisionWindowPauseDraftSchema } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationVisionWindowPauseDraft } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import type { SavedVisionWindow } from "../../../../../contracts/src/vision-window-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { nextPumpVersion as next } from "../primitives/water-syringe-motion.js";

type Identity = Readonly<{ commit_id: string; operation_id: string; pause_id: string; now_ms: number }>;
const validate = createValidator(TitrationVisionWindowPauseDraftSchema);

export function confirmedStop(device: SimulationDeviceEntity): boolean {
  const { mode, armed, resources } = device.value;
  const stopped = resources.SYRINGE.stopped;
  return mode === MotionMode.Hold && armed.knowledge === StateCertainty.Known && !armed.value
    && stopped.knowledge === StateCertainty.Known && stopped.value && stopped.basis === PhysicalBasis.BoardReported
    && sameValue(armed.evidence_ids, stopped.evidence_ids);
}

export function lostWindowProgress(task: SimulationTaskEntity, device: SimulationDeviceEntity, window: SavedVisionWindow, now_ms: number) {
  const { binding, dose_epoch } = window.commit.payload, current = task.value, progress = current.progress;
  if (!matchesPublishedEntity(task, window.commit.changes[0].replacement) || current.status !== TaskStatus.Running || current.inflight_unit !== null
    || progress?.action !== ActionType.Titrate || progress.stage !== TitrationStage.Vision || progress.dose_epoch !== dose_epoch
    || device.entity_id !== binding.device_id || now_ms < Date.parse(current.updated_at)) return null;
  return progress;
}

export function pauseTitrationVisionWindow(task: SimulationTaskEntity, device: SimulationDeviceEntity, window: SavedVisionWindow,
  identity: Identity): TitrationVisionWindowPauseDraft | null {
  const progress = lostWindowProgress(task, device, window, identity.now_ms);
  if (!progress) return null;
  const { binding } = window.commit.payload, current = task.value;
  const stopped = confirmedStop(device);
  const pause = { pause_id: identity.pause_id, action_id: binding.action_id, reconciliation_id: null, allowed_operations: [],
    required_items: stopped ? [{ kind: TaskRequirementKind.VisionReady, vision_session_id: binding.vision_session_id }] : [],
    ...(stopped ? { locked: false, reason: PauseReason.VisionUnavailable } : { locked: true, reason: PauseReason.DeviceUnknown }) };
  const window_event_id = window.receipt.event_id;
  const checked = validate({ event_type: JournalEventType.TitrationLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { task_id: task.entity_id, action_id: binding.action_id, operation_id: identity.operation_id, vision_session_id: binding.vision_session_id },
    payload: { operation: TitrationLifecycleOperation.PauseVisionWindow, action_result: null, device_id: device.entity_id,
      expected_device_version: device.version, pause_id: identity.pause_id, now_ms: identity.now_ms },
    input_event_ids: [window_event_id], settlement_keys: [`vision/loss/${window_event_id}`],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version,
      replacement: { ...task, version: next(task.version), value: { ...current, status: TaskStatus.Paused, task_version: next(current.task_version),
        progress_seq: next(current.progress_seq), updated_at: new Date(identity.now_ms).toISOString(), progress: { ...progress, dose_epoch: null }, pause } } }] });
  return checked.valid ? immutableCopy(checked.value) : null;
}
