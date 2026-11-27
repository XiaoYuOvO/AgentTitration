import { knownStoppedResidue, clearedResidueDevice } from "../core/residue-device.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { ClientPurpose } from "../../../../../contracts/src/common.js";
import { MotionMode } from "../../../../../contracts/src/device-results.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { PauseReason, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { TitrationLifecycleOperation, type TitrationDispositionDraft } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import { TitrationConclusion } from "../../../../../contracts/src/titration-progress.js";
import { intakeDependencyVersions } from "../../actions/transfer/index.js";
import { nextTitrationIntakeVersion as next } from "./titration-intake-context.js";
import { TitrationSegmentError, TitrationSegmentErrorCode } from "./titration-segment-context.js";

type Declaration = Omit<TitrationDispositionDraft["payload"], "operation" | "action_result">;
function requireState(condition: boolean): asserts condition {
  if (!condition) throw new TitrationSegmentError(TitrationSegmentErrorCode.InvalidState);
}
function residueStage(progress: SimulationTaskEntity["value"]["progress"]) {
  return progress?.action === ActionType.Titrate && !progress.completed && progress.stage === TitrationStage.Residue
    && progress.endpoint?.conclusion === TitrationConclusion.Completed && progress.dose_epoch === null && progress.active_segment === null
    && progress.pending_unit_id === null;
}
function taskAwaitsResidue(task: SimulationTaskEntity): boolean {
  const { progress, status, pause, inflight_unit, cancel_intent, budgets } = task.value;
  return status === TaskStatus.Paused && pause?.reason === PauseReason.ResidueRemaining && !pause.locked && residueStage(progress)
    && !inflight_unit && !cancel_intent && budgets.every(item => item.reserved_steps === "0");
}
export function residueDispositionAvailable(task: SimulationTaskEntity, device: SimulationDeviceEntity): boolean {
  return taskAwaitsResidue(task) && knownStoppedResidue(device);
}
function postCleanStrokeFits(task: SimulationTaskEntity, position: number): boolean {
  const { plan, action_index, snapshot } = task.value, action = plan.move_list[action_index];
  const profile = snapshot.resource_profiles.SYRINGE;
  const end = position + (action?.action === ActionType.Titrate && (action.post_clean_count ?? 0) > 0 ? snapshot.actions.post_clean.aspirate.delta_steps * profile.direction : 0);
  return position >= profile.min_position && position <= profile.max_position && end >= profile.min_position && end <= profile.max_position;
}
export function dispositionRequestProblem(task: SimulationTaskEntity, device: SimulationDeviceEntity, declaration: Declaration["disposition"]) {
  const { progress } = task.value;
  if (!taskAwaitsResidue(task)) return "打开原任务的运行记录，复核当前暂停、在途操作及预算预留。";
  if (progress?.action !== ActionType.Titrate || progress.endpoint?.event_id !== declaration.endpoint_event_id)
    return "终点事件编号与原任务不符。请在原任务的余液处置页复读终点，MCP 采用 residue_resume 中的 endpoint_event_id。";
  if (declaration.expected_device_state_version !== device.value.device_state_version)
    return `设备已更新到 v${device.value.device_state_version}。请在余液处置页刷新注射泵读数，再核对清空声明。`;
  if (!knownStoppedResidue(device)) return "针筒余液或注射泵停稳依据尚未确认。请查看设备状态及问题处置页。";
  if (!declaration.note.trim()) return "请在余液处置页填写现场清空说明。";
  if (!postCleanStrokeFits(task, declaration.syringe_position_steps))
    return "声明泵位或后清洗所需行程超出工作范围。请复核清空后的实际泵位及清洗行程。";
  return null;
}
function matchesManagementRequest(task: SimulationTaskEntity, declaration: Declaration, correlation: TitrationDispositionDraft["correlation"]): boolean {
  return (correlation.purpose === ClientPurpose.Mcp || correlation.purpose === ClientPurpose.Management)
    && correlation.session_id !== undefined && correlation.request_id !== undefined && task.entity_id === correlation.task_id
    && declaration.expected_task_version === task.value.task_version && declaration.expected_plan_revision === task.value.plan_revision
    && declaration.pause_id === task.value.pause?.pause_id && declaration.now_ms >= Date.parse(task.value.updated_at);
}
function verifiedSyringe(device: SimulationDeviceEntity, declaration: Declaration): boolean {
  const { disposition, verified_device_state_version } = declaration, { value } = device;
  return device.entity_id === declaration.device_id && value.mode === MotionMode.Idle && value.armed.value === true
    && value.device_state_version === verified_device_state_version && verified_device_state_version >= disposition.expected_device_state_version
    && value.resources.SYRINGE.position.value === disposition.syringe_position_steps;
}
export function verifiedDispositionProgress(task: SimulationTaskEntity, device: SimulationDeviceEntity, declaration: Declaration,
  correlation: TitrationDispositionDraft["correlation"]) {
  const { disposition } = declaration, { progress } = task.value;
  requireState(residueDispositionAvailable(task, device) && matchesManagementRequest(task, declaration, correlation)
    && progress?.action === ActionType.Titrate && !progress.completed && progress.action_id === correlation.action_id
    && progress.endpoint?.event_id === disposition.endpoint_event_id);
  requireState(verifiedSyringe(device, declaration));
  requireState(disposition.syringe_volume_ml === 0 && disposition.note.trim().length > 0 && device.value.liquid_path.knowledge === StateCertainty.Known);
  return progress;
}
export function disposeTitrationResidue(task: SimulationTaskEntity, device: SimulationDeviceEntity, declaration: Declaration,
  commit_id: string, correlation: TitrationDispositionDraft["correlation"]): TitrationDispositionDraft {
  const { expected_task_version, disposition, now_ms } = declaration;
  const progress = verifiedDispositionProgress(task, device, declaration, correlation);
  const pump = device.value.resources.SYRINGE;
  const updatedDevice = clearedResidueDevice(device, commit_id, next);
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
