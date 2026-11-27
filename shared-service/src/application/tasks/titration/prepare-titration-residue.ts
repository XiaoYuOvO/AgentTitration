import { discardSteps } from "../../../domain/titration-residue.js";
import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { CommunicationState, MotionMode } from "../../../../../contracts/src/device-results.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { TaskPause } from "../../../../../contracts/src/task-state.js";
import { isConfirmedTitrationEndpoint, TitrationLifecycleOperation, TitrationResidueDraftSchema } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import type { SavedTitrationEndpoint, TitrationResidueDraft } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import { TitrationConclusion } from "../../../../../contracts/src/titration-progress.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { nextTitrationIntakeVersion as next } from "./titration-intake-context.js";
import { TitrationSegmentError, TitrationSegmentErrorCode as Code } from "./titration-segment-context.js";

type Input = Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity }>;
export type TitrationResidueIdentity = Readonly<{ commit_id: string; operation_id: string; pause_id: string; now_ms: number }>;
const validate = createValidator(TitrationResidueDraftSchema);
function check(condition: boolean): asserts condition { if (!condition) throw new TitrationSegmentError(Code.InvalidState); }
function endpointReceiptMatches({ task, device }: Input, saved: SavedTitrationEndpoint): boolean {
  return isConfirmedTitrationEndpoint(saved.commit) && matchesPublishedEntity(task, saved.commit.changes[0].replacement)
    && saved.commit.payload.binding.device_id === device.entity_id;
}
export function settledTitrationDose(progress: ActiveTitrationProgress): boolean {
  return progress.dose_epoch === null && progress.pending_unit_id === null && progress.active_segment === null && progress.reserved_steps === "0";
}
export function confirmedEndpoint(input: Input, saved: SavedTitrationEndpoint) {
  check(endpointReceiptMatches(input, saved));
  const { task } = input;
  const { progress, status, pause, inflight_unit, cancel_intent } = task.value;
  check(status === TaskStatus.Running && pause === null && inflight_unit === null && !cancel_intent);
  check(progress?.action === ActionType.Titrate && !progress.completed && progress.stage === TitrationStage.Residue);
  check(progress.endpoint?.conclusion === TitrationConclusion.Completed && progress.endpoint.event_id === saved.receipt.event_id);
  check(settledTitrationDose(progress));
  return progress;
}
export function residuePause(device: SimulationDeviceEntity["value"], action_id: string, pause_id: string, task: SimulationTaskEntity): TaskPause | null {
  const { comm_state, communication_generation, mode, liquid_path, unresolved_effects } = device;
  const { stopped } = device.resources.SYRINGE;
  const fields = { action_id, pause_id, required_items: [], reconciliation_id: null };
  if (comm_state !== CommunicationState.Synced || communication_generation === null || mode !== MotionMode.Idle
    || stopped.knowledge !== StateCertainty.Known || !stopped.value || liquid_path.knowledge !== StateCertainty.Known || unresolved_effects.length > 0) {
    return { ...fields, reason: PauseReason.DeviceUnknown, locked: true,
      allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] };
  }
  if (liquid_path.syringe_contents.value.volume_nl.numerator === "0" || discardSteps(task, device) !== undefined) return null;
  return { ...fields, reason: PauseReason.ResidueRemaining, locked: false,
    allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] };
}
export function prepareTitrationResidue(input: Input, saved: SavedTitrationEndpoint, identity: TitrationResidueIdentity): TitrationResidueDraft {
  const { task, device } = input, actionProgress = confirmedEndpoint(input, saved);
  const pause = residuePause(device.value, actionProgress.action_id, identity.pause_id, task);
  check(Number.isSafeInteger(identity.now_ms) && identity.now_ms >= Date.parse(task.value.updated_at));
  const endpoint = saved.receipt.event_id;
  const checked = validate({ event_type: JournalEventType.TitrationLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...saved.commit.correlation, operation_id: identity.operation_id },
    payload: { operation: TitrationLifecycleOperation.CheckResidue, action_result: null, endpoint_event_id: endpoint,
      device_id: device.entity_id, expected_device_version: device.version, pause_id: identity.pause_id, now_ms: identity.now_ms },
    input_event_ids: [endpoint], settlement_keys: [`vision/endpoint/${endpoint}/residue`],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version,
      replacement: { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version),
        progress_seq: next(task.value.progress_seq), updated_at: new Date(identity.now_ms).toISOString(),
        status: pause === null ? TaskStatus.Running : TaskStatus.Paused, pause,
        progress: { ...actionProgress, stage: pause === null ? TitrationStage.PostClean : TitrationStage.Residue, node_index: next(actionProgress.node_index) } } } }] });
  check(checked.valid);
  return immutableCopy(checked.value);
}
