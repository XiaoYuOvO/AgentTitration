import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { CommunicationState, MotionMode } from "../../../../../contracts/src/device-results.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { PauseReason, TaskAllowedOperation, TaskRequirementKind, TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { TaskPause } from "../../../../../contracts/src/task-state.js";
import { TitrationLifecycleOperation, TitrationVisionControlDraftSchema } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationVisionControlDraft } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import { RefillRequestPhase, TitrationConclusion } from "../../../../../contracts/src/titration-progress.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { VisionRunControlKind } from "../../../../../contracts/src/vision-run-control.js";
import type { VisionRunNotice } from "../../../../../contracts/src/vision-run-control.js";
import type { VisionBinding } from "../../../../../contracts/src/vision-session.js";
import type { SavedVisionWindow } from "../../../../../contracts/src/vision-window-commit.js";
import { immutableCopy } from "../../../domain/collections.js";
import { remainingBudgetSteps } from "../../../domain/dose-allowance.js";
import { minimumRequestNl, quantizeVolumeNl } from "../../../domain/numeric.js";
import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { nextTitrationIntakeVersion as next, titrationIntakeTimestamp } from "./titration-intake-context.js";

export type TitrationVisionControlInput = Readonly<{ commit_id: string; operation_id: string; pause_id: string | null; now_ms: number; control: VisionRunNotice }>;
export type SavedVisionControl = Readonly<{ event_id: string; progress_seq: number }>;
const validate = createValidator(TitrationVisionControlDraftSchema);

function atControlBoundary({ value }: SimulationTaskEntity, progress: ActiveTitrationProgress, dose_epoch: string, completed: boolean): boolean {
  const { stage } = progress;
  return value.status === TaskStatus.Running && !value.cancel_intent && value.inflight_unit === null
    && progress.endpoint === null && progress.active_segment === null && progress.pending_unit_id === null
    && progress.reserved_steps === "0" && value.budgets.every(budget => budget.reserved_steps === "0")
    && (progress.dose_epoch === null || progress.dose_epoch === dose_epoch)
    && (stage === TitrationStage.Vision || stage === TitrationStage.FinalReview || (completed && stage === TitrationStage.Refill));
}
function stableDevice(device: SimulationDeviceEntity["value"]): boolean {
  const { comm_state, communication_generation, mode, resources, unresolved_effects } = device;
  const { stopped } = resources.SYRINGE;
  return comm_state === CommunicationState.Synced && communication_generation !== null && mode === MotionMode.Idle
    && unresolved_effects.length === 0 && stopped.knowledge === StateCertainty.Known && stopped.value;
}
function sameBinding(task: SimulationTaskEntity, device: SimulationDeviceEntity, progress: ActiveTitrationProgress, binding: VisionBinding): boolean {
  return task.entity_id === binding.task_id && device.entity_id === binding.device_id && progress.action_id === binding.action_id
    && progress.vision_session_id === binding.vision_session_id && task.value.plan_revision === binding.plan_revision
    && progress.plan_revision === binding.plan_revision;
}
export function unavailablePause(task: SimulationTaskEntity, progress: ActiveTitrationProgress, pause_id: string): { pause: TaskPause; stage: TitrationStage } {
  const calibration = task.value.snapshot.calibrations.SYRINGE;
  const exhausted = remainingBudgetSteps(BigInt(progress.budget_nl), BigInt(progress.used_steps), 0n, calibration)
    < quantizeVolumeNl(minimumRequestNl(calibration), calibration);
  const pause = { pause_id, action_id: progress.action_id, reason: PauseReason.VisionUnavailable, locked: false as const, reconciliation_id: null };
  return exhausted
    ? { stage: TitrationStage.FinalReview, pause: { ...pause, allowed_operations: [TaskAllowedOperation.ReviseBudget, TaskAllowedOperation.Cancel],
      required_items: [{ kind: TaskRequirementKind.BudgetRevision, action_id: progress.action_id, plan_revision: progress.plan_revision }] } }
    : { stage: TitrationStage.Vision, pause: { ...pause, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel],
      required_items: [{ kind: TaskRequirementKind.VisionReady, vision_session_id: progress.vision_session_id }] } };
}

export function visionControlProgress(task: SimulationTaskEntity, device: SimulationDeviceEntity, window: SavedVisionWindow,
  input: TitrationVisionControlInput) {
  const { binding, dose_epoch } = window.commit.payload, { value } = task, { progress } = value;
  const { control, pause_id } = input, completed = control.kind === VisionRunControlKind.Completed;
  if (progress?.action !== ActionType.Titrate || progress.completed || !sameBinding(task, device, progress, binding)
    || !atControlBoundary(task, progress, dose_epoch, completed) || !stableDevice(device.value)
    || completed !== (pause_id === null)) return null;
  return progress;
}

export function recordTitrationVisionControl(task: SimulationTaskEntity, device: SimulationDeviceEntity, window: SavedVisionWindow,
  input: TitrationVisionControlInput): TitrationVisionControlDraft | null {
  const { binding } = window.commit.payload, { value } = task;
  const { control, pause_id, now_ms } = input, completed = control.kind === VisionRunControlKind.Completed;
  const progress = visionControlProgress(task, device, window, input);
  if (!progress) return null;
  const endpoint = completed ? { conclusion: TitrationConclusion.Completed, event_id: input.commit_id,
    vision_session_id: binding.vision_session_id, plan_revision: binding.plan_revision, binding_id: binding.binding_id } : null;
  const { pause, stage } = pause_id === null ? { pause: null, stage: TitrationStage.Residue } : unavailablePause(task, progress, pause_id);
  const refill_request = progress.refill_request && { ...progress.refill_request, phase: RefillRequestPhase.Cancelled };
  const event = window.receipt.event_id;
  const checked = validate({ event_type: JournalEventType.TitrationLifecycleCommitted, commit_id: input.commit_id,
    correlation: { task_id: task.entity_id, action_id: binding.action_id, vision_session_id: binding.vision_session_id, operation_id: input.operation_id },
    input_event_ids: [event], settlement_keys: [`vision/control/${binding.binding_id}/${control.request_id}`],
    payload: { operation: TitrationLifecycleOperation.RecordVisionControl, action_result: null, binding, control,
      expected_device_version: device.version, pause_id, now_ms },
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version,
      replacement: { ...task, version: next(task.version), value: { ...value, status: pause ? TaskStatus.Paused : TaskStatus.Running, pause,
        task_version: next(value.task_version), progress_seq: next(value.progress_seq), updated_at: titrationIntakeTimestamp(task, now_ms),
        progress: { ...progress, stage, node_index: next(progress.node_index), endpoint, refill_request, dose_epoch: null, final_review: null } } } }] });
  return checked.valid ? immutableCopy(checked.value) : null;
}
