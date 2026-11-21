import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { ClientPurpose } from "../../../../../contracts/src/common.js";
import { CommunicationState, MotionMode } from "../../../../../contracts/src/device-results.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { PhysicalBasis, StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { PauseReason, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { TitrationLifecycleOperation, type TitrationDispositionDraft } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import { TitrationConclusion } from "../../../../../contracts/src/titration-progress.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { nextTitrationIntakeVersion as next } from "./titration-intake-context.js";
import { TitrationSegmentError, TitrationSegmentErrorCode } from "./titration-segment-context.js";

type Declaration = Omit<TitrationDispositionDraft["payload"], "operation" | "action_result">;
function requireState(condition: boolean): asserts condition {
  if (!condition) throw new TitrationSegmentError(TitrationSegmentErrorCode.InvalidState);
}
function taskAwaitsResidue(task: SimulationTaskEntity): boolean {
  const { progress, status, pause, inflight_unit, cancel_intent, budgets } = task.value;
  return status === TaskStatus.Paused && pause?.reason === PauseReason.ResidueRemaining && !pause.locked
    && progress?.action === ActionType.Titrate && !progress.completed && progress.stage === TitrationStage.Residue
    && progress.endpoint?.conclusion === TitrationConclusion.Completed && progress.dose_epoch === null && progress.active_segment === null
    && progress.pending_unit_id === null && !inflight_unit && !cancel_intent && budgets.every(item => item.reserved_steps === "0");
}
function knownStoppedResidue(device: SimulationDeviceEntity): boolean {
  const state = device.value, pump = state.resources.SYRINGE;
  return state.comm_state === CommunicationState.Synced && state.communication_generation !== null && (state.mode === MotionMode.Idle || state.mode === MotionMode.Unarmed)
    && state.unresolved_effects.length === 0 && state.liquid_path.knowledge === StateCertainty.Known
    && BigInt(state.liquid_path.syringe_contents.value.volume_nl.numerator) > 0n
    && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value && pump.position.knowledge === StateCertainty.Known;
}
export function residueDispositionAvailable(task: SimulationTaskEntity, device: SimulationDeviceEntity): boolean {
  return taskAwaitsResidue(task) && knownStoppedResidue(device);
}
export function requireDispositionRequest(task: SimulationTaskEntity, device: SimulationDeviceEntity, declaration: Declaration["disposition"]) {
  const { progress, plan, action_index, snapshot } = task.value, action = plan.move_list[action_index];
  const profile = snapshot.resource_profiles.SYRINGE, position = declaration.syringe_position_steps;
  const end = position + (action?.action === ActionType.Titrate && (action.post_clean_count ?? 0) > 0 ? snapshot.actions.post_clean.aspirate.delta_steps * profile.direction : 0);
  requireState(residueDispositionAvailable(task, device) && progress?.action === ActionType.Titrate && progress.endpoint?.event_id === declaration.endpoint_event_id
    && declaration.expected_device_state_version === device.value.device_state_version && declaration.note.trim().length > 0
    && position >= profile.min_position && position <= profile.max_position && end >= profile.min_position && end <= profile.max_position);
}
function matchesManagementRequest(task: SimulationTaskEntity, declaration: Declaration, correlation: TitrationDispositionDraft["correlation"]): boolean {
  return (correlation.purpose === ClientPurpose.Mcp || correlation.purpose === ClientPurpose.Management)
    && correlation.session_id !== undefined && correlation.request_id !== undefined && task.entity_id === correlation.task_id
    && declaration.expected_task_version === task.value.task_version && declaration.expected_plan_revision === task.value.plan_revision
    && declaration.pause_id === task.value.pause?.pause_id && declaration.now_ms >= Date.parse(task.value.updated_at);
}
export function disposeTitrationResidue(task: SimulationTaskEntity, device: SimulationDeviceEntity, declaration: Declaration,
  commit_id: string, correlation: TitrationDispositionDraft["correlation"]): TitrationDispositionDraft {
  const { expected_task_version, disposition, now_ms } = declaration, { progress } = task.value;
  const path = device.value.liquid_path, pump = device.value.resources.SYRINGE;
  requireState(residueDispositionAvailable(task, device) && matchesManagementRequest(task, declaration, correlation)
    && progress?.action === ActionType.Titrate && !progress.completed && progress.action_id === correlation.action_id
    && progress.endpoint?.event_id === disposition.endpoint_event_id && device.entity_id === declaration.device_id
    && device.value.mode === MotionMode.Idle && device.value.armed.value === true && device.value.device_state_version === declaration.verified_device_state_version
    && declaration.verified_device_state_version >= disposition.expected_device_state_version && pump.position.value === disposition.syringe_position_steps
    && disposition.syringe_volume_ml === 0 && disposition.note.trim().length > 0
    && path.knowledge === StateCertainty.Known);
  const version = next(device.value.device_state_version);
  const updatedDevice: SimulationDeviceEntity = { ...device, version: next(device.version), value: { ...device.value, device_state_version: version,
    liquid_path: { ...path, version: next(path.version), last_source: null, skip_basis: null, evidence_ids: [...new Set([...path.evidence_ids, commit_id])],
      syringe_contents: { ...path.syringe_contents, basis: PhysicalBasis.OperatorDeclared, evidence_ids: [commit_id], device_state_version: version,
        value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } } } } };
  const updatedTask: SimulationTaskEntity = { ...task, version: next(task.version), value: { ...task.value, status: TaskStatus.Running, pause: null,
    task_version: next(expected_task_version), progress_seq: next(task.value.progress_seq), updated_at: new Date(now_ms).toISOString(),
    progress: { ...progress, stage: TitrationStage.PostClean, node_index: next(progress.node_index),
      dependency_versions: intakeDependencyVersions(updatedDevice, progress.dependency_versions.sources) } } };
  let input_event_ids: TitrationDispositionDraft["input_event_ids"] = [disposition.endpoint_event_id];
  if (declaration.verified_device_state_version !== disposition.expected_device_state_version) {
    const observed = pump.position.evidence_ids[0];
    requireState(observed !== undefined);
    input_event_ids = [disposition.endpoint_event_id, observed];
  }
  return { event_type: JournalEventType.TitrationLifecycleCommitted, commit_id, correlation, input_event_ids,
    settlement_keys: [`titration/residue/${disposition.endpoint_event_id}/dispose`], payload: { operation: TitrationLifecycleOperation.DisposeResidue, action_result: null, ...declaration },
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version, replacement: updatedTask },
      { entity_kind: device.entity_kind, entity_id: device.entity_id, expected_version: device.version, replacement: updatedDevice }] };
}
