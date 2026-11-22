import type { StartupProgress } from "../../../../contracts/src/action-progress.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import type { StartupInspectionDraft } from "../../../../contracts/src/startup-lifecycle-commit.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { TaskStatus, type TaskPause } from "../../../../contracts/src/task-state.js";
import { startupReadiness } from "../../application/actions/startup-inspection.js";
import { StartupInspectionError } from "../../application/actions/startup-inspection-context.js";
import { startupPause } from "../../application/tasks/actions/startup-inspection-commit.js";
import { nextStartupVersion as next, StartupTaskContext } from "../../application/tasks/actions/startup-task-context.js";
import { sameValue } from "../../domain/collections.js";

function inspectionStatus(paused: boolean, finished: boolean): TaskStatus {
  if (paused) return TaskStatus.Paused;
  return finished ? TaskStatus.Succeeded : TaskStatus.Running;
}
function inspectedTaskMatches(context: StartupTaskContext, proposed: StartupProgress, paused: TaskPause | null, draft: StartupInspectionDraft): boolean {
  const { task, running, now } = context, replacement = draft.changes[0].replacement.value;
  const finished = paused === null && task.value.plan.move_list.length === 1;
  const advance = paused === null && !finished;
  const progress = advance ? null : proposed;
  const progressed = advance || !sameValue(progress, task.value.progress);
  return sameValue(replacement, { ...running.value, status: inspectionStatus(paused !== null, finished),
    pause: paused, progress, action_index: advance ? 1 : 0, finished_at: finished ? now : null, updated_at: now,
    task_version: next(task.value.task_version), progress_seq: progressed ? next(task.value.progress_seq) : task.value.progress_seq });
}
function inspectionEvidenceMatches(context: StartupTaskContext, device: SimulationDeviceEntity, draft: StartupInspectionDraft): boolean {
  const { progress, definition } = context, { payload } = draft;
  const ready = startupReadiness({ progress, definition, device, required_resources: progress.required_resources }, payload.preparation_version === undefined);
  if (typeof ready === "string") return payload.action_result === null && inspectedTaskMatches(context, progress, startupPause(progress.action_id, ready, payload.pause_id), draft);
  const result = payload.action_result;
  return result?.completed_at === context.now && sameValue(result.progress, ready.complete()) && inspectedTaskMatches(context, result.progress, null, draft);
}
export function startupInspectionMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, draft: StartupInspectionDraft): boolean {
  const { payload, correlation } = draft;
  const task = entities.get(`task/${correlation.task_id}`), device = entities.get(`device/${payload.device_id}`);
  if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== payload.expected_device_version) return false;
  try {
    const input = { task, device, now_ms: payload.now_ms }, context = StartupTaskContext.create(input, payload.parent_node_id);
    if (correlation.action_id !== context.progress.action_id) return false;
    return inspectionEvidenceMatches(context, device, draft);
  } catch (error) { if (error instanceof StartupInspectionError) return false; throw error; }
}
