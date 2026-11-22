import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { NativeOperation } from "../../../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../../../contracts/src/journal.js";
import type { SavedDeviceFact } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { PauseReason, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { TitrationLifecycleOperation, TitrationUnknownDoseDraftSchema } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationUnknownDoseDraft } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import type { SavedTitrationSegment } from "../../../../../contracts/src/titration-segment.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { deviceBoundarySettlement } from "../core/device-boundary-task-control.js";
import { nextPumpVersion as next } from "../primitives/water-syringe-motion.js";

type Identity = Readonly<{ commit_id: string; operation_id: string; pause_id: string; now_ms: number }>;
const validate = createValidator(TitrationUnknownDoseDraftSchema);

function matchesDoseIdentity(segment: SavedTitrationSegment, fact: SavedDeviceFact): boolean {
  const { correlation, payload } = segment.reserve.commit;
  return fact.operation_id === correlation.operation_id && fact.originating_service_instance_id === payload.binding.service_instance_id
    && fact.originating_communication_generation === correlation.communication_generation
    && fact.observed_communication_generation === correlation.communication_generation;
}

function matchesUnknownDose(segment: SavedTitrationSegment, fact: SavedDeviceFact): boolean {
  const unit = segment.reserve.commit.changes[0].replacement.value.inflight_unit;
  const observation = fact.observation;
  if (unit?.command.operation !== NativeOperation.PumpMove || observation.kind !== ObservationKind.Terminal) return false;
  const result = observation.result;
  return matchesDoseIdentity(segment, fact) && result.operation === NativeOperation.PumpMove && result.result_code === TerminalCode.Unknown && result.effect === Effect.Unknown
    && result.payload.requested_steps === unit.command.params.delta_steps && result.payload.board_delta === null;
}

export function unknownDoseBasis(task: SimulationTaskEntity, segment: SavedTitrationSegment, fact: SavedDeviceFact, now_ms: number): boolean {
  const reserve = segment.reserve.commit, progress = task.value.progress;
  return segment.settle === null && deviceBoundarySettlement(reserve.changes[0].replacement, task) !== null
    && progress?.action === ActionType.Titrate && !progress.completed && progress.stage === TitrationStage.Vision && progress.dose_epoch === null
    && now_ms >= Date.parse(task.value.updated_at) && matchesUnknownDose(segment, fact);
}

export function pauseUnknownTitrationDose(task: SimulationTaskEntity, segment: SavedTitrationSegment, fact: SavedDeviceFact, identity: Identity): TitrationUnknownDoseDraft | null {
  if (!unknownDoseBasis(task, segment, fact, identity.now_ms)) return null;
  const reserve = segment.reserve.commit, current = task.value;
  const binding = reserve.payload.binding;
  const draft = validate({ event_type: JournalEventType.TitrationLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { task_id: task.entity_id, action_id: binding.action_id, vision_session_id: binding.vision_session_id, operation_id: identity.operation_id },
    payload: { operation: TitrationLifecycleOperation.PauseUnknownDose, action_result: null, segment_request_id: reserve.payload.request.request_id,
      pause_id: identity.pause_id, now_ms: identity.now_ms },
    input_event_ids: [fact.event_id], settlement_keys: [`vision/unknown-dose/${reserve.correlation.operation_id}`],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version,
      replacement: { ...task, version: next(task.version), value: { ...current, status: TaskStatus.Paused, task_version: next(current.task_version),
        progress_seq: next(current.progress_seq), updated_at: new Date(identity.now_ms).toISOString(), pause: { pause_id: identity.pause_id,
          action_id: binding.action_id, reason: PauseReason.DeviceUnknown, locked: true, reconciliation_id: null, required_items: [], allowed_operations: [] } } } }] });
  return draft.valid ? immutableCopy(draft.value) : null;
}
