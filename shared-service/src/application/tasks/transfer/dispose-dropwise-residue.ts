import { MotionMode } from "../../../../../contracts/src/device-results.js";
import { DropwiseLifecycleOperation, type DropwiseDispositionDraft } from "../../../../../contracts/src/dropwise-lifecycle-commit.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { DropwiseResidueDisposition } from "../../../../../contracts/src/titration-residue.js";
import { intakeDependencyVersions } from "../../actions/transfer/index.js";
import { clearedResidueDevice, knownStoppedResidue } from "../core/residue-device.js";
import { dropwiseResiduePause } from "./dropwise-clean-task-control.js";
import { requireDropwiseIntake as check } from "../../actions/dropwise/index.js";
import { nextDropwiseIntakeVersion as next } from "./dropwise-intake-context.js";

type Declaration = Omit<DropwiseDispositionDraft["payload"], "operation" | "action_result">;
export function dropwiseDispositionAvailable(task: SimulationTaskEntity, device: SimulationDeviceEntity): boolean {
  if (!dropwiseResiduePause(task) || !knownStoppedResidue(device)) return false;
  const { progress, cancel_intent, budgets } = task.value;
  return progress?.action === ActionType.Dropwise && progress.pending_unit_id === null
    && progress.clean_progress?.pending_unit_id === null && progress.delivered_steps === progress.total_steps
    && !cancel_intent && budgets.every(item => item.reserved_steps === "0");
}
function requireDeclaration(task: SimulationTaskEntity, disposition: DropwiseResidueDisposition): void {
  const { snapshot, action_ids, action_index } = task.value;
  const profile = snapshot.resource_profiles.SYRINGE, position = disposition.syringe_position_steps;
  const end = position + snapshot.actions.post_clean.aspirate.delta_steps * profile.direction;
  check(disposition.action_id === action_ids[action_index] && disposition.syringe_volume_ml === 0);
  check(disposition.note.trim().length > 0 && disposition.authorization_source.trim().length > 0);
  check(position >= profile.min_position && position <= profile.max_position && end >= profile.min_position && end <= profile.max_position);
}
export function requireDropwiseDispositionRequest(task: SimulationTaskEntity, device: SimulationDeviceEntity, disposition: DropwiseResidueDisposition): void {
  check(dropwiseDispositionAvailable(task, device) && device.value.device_state_version === disposition.expected_device_state_version);
  requireDeclaration(task, disposition);
}
function verifiedEvidence(device: SimulationDeviceEntity, declaration: Declaration): DropwiseDispositionDraft["input_event_ids"] {
  const { disposition, verified_device_state_version } = declaration;
  const state = device.value, position = state.resources.SYRINGE.position;
  check(state.mode === MotionMode.Idle && state.armed.value === true && position.value === disposition.syringe_position_steps);
  check(device.entity_id === declaration.device_id && state.device_state_version === verified_device_state_version);
  if (verified_device_state_version === disposition.expected_device_state_version) return [];
  const evidence = position.evidence_ids[0];
  check(verified_device_state_version > disposition.expected_device_state_version && evidence !== undefined);
  return [evidence];
}
export function confirmDropwiseDisposition(task: SimulationTaskEntity, device: SimulationDeviceEntity, declaration: Declaration,
  correlation: DropwiseDispositionDraft["correlation"]) {
  const { progress, pause, task_version, plan_revision, updated_at } = task.value;
  const { disposition, now_ms } = declaration;
  check(dropwiseDispositionAvailable(task, device) && progress?.action === ActionType.Dropwise && !progress.completed);
  check(task_version === declaration.expected_task_version && plan_revision === declaration.expected_plan_revision && pause?.pause_id === declaration.pause_id);
  check(task.entity_id === correlation.task_id && correlation.action_id === progress.action_id && progress.action_id === disposition.action_id);
  check(now_ms >= Date.parse(updated_at));
  requireDeclaration(task, disposition);
  return { progress, input_event_ids: verifiedEvidence(device, declaration) };
}
export function disposeDropwiseResidue(task: SimulationTaskEntity, device: SimulationDeviceEntity, declaration: Declaration,
  commit_id: string, correlation: DropwiseDispositionDraft["correlation"]): DropwiseDispositionDraft {
  const { task_version, progress_seq } = task.value, { now_ms } = declaration;
  const { progress, input_event_ids } = confirmDropwiseDisposition(task, device, declaration, correlation);
  const updatedDevice = clearedResidueDevice(device, commit_id, next);
  const updatedTask: SimulationTaskEntity = { ...task, version: next(task.version), value: { ...task.value, status: TaskStatus.Running, pause: null,
    task_version: next(task_version), progress_seq: next(progress_seq), updated_at: new Date(now_ms).toISOString(),
    progress: { ...progress, dependency_versions: intakeDependencyVersions(updatedDevice, progress.dependency_versions.sources) } } };
  return { event_type: JournalEventType.DropwiseLifecycleCommitted, commit_id, correlation, input_event_ids,
    settlement_keys: [`dropwise/residue/${declaration.pause_id}/dispose`], payload: { ...declaration, operation: DropwiseLifecycleOperation.DisposeResidue, action_result: null },
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version, replacement: updatedTask },
      { entity_kind: device.entity_kind, entity_id: device.entity_id, expected_version: device.version, replacement: updatedDevice }] };
}
