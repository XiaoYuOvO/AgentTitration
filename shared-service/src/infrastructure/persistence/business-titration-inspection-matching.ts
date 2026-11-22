import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../../contracts/src/task-state.js";
import type { TitrationInspectionDraft } from "../../../../contracts/src/titration-lifecycle-commit.js";
import { inspectTransferResidue } from "../../application/actions/inspect-transfer-residue.js";
import { fixedTitrationProject, requireInitialTitrationBudget, TitrationInspectionError } from "../../application/actions/titration-inspection-context.js";
import { intakeDependencyVersions } from "../../application/actions/water-transfer-dependencies.js";
import { inspectionTimestamp } from "../../application/tasks/core/task-inspection-state.js";
import { inspectionStartProgress } from "../../application/tasks/titration/titration-inspection-commit.js";
import { sameValue } from "../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";

function matchesInspectionResult(draft: TitrationInspectionDraft, initial: ReturnType<typeof inspectionStartProgress>,
  device: SimulationDeviceEntity, residue: ReturnType<typeof inspectTransferResidue>): boolean {
  const { status, pause, progress } = draft.changes[0].replacement.value;
  if (residue.reason === PauseReason.SourceUnavailable) return false;
  if (residue.reason === null) {
    const stage = residue.wholeSteps > 0n ? TitrationStage.Target : TitrationStage.Source;
    return status === TaskStatus.Running && pause === null && sameValue(progress, { ...initial, stage,
      node_index: initial.node_index + 1, dependency_versions: intakeDependencyVersions(device, []) });
  }
  const locked = residue.reason === PauseReason.DeviceUnknown;
  return status === TaskStatus.Paused && sameValue(progress, initial) && sameValue(pause, { pause_id: draft.payload.pause_id,
    action_id: initial.action_id, reason: residue.reason, locked, required_items: [], reconciliation_id: null,
    allowed_operations: locked ? [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] : [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] });
}

function taskFieldsMatch(task: SimulationTaskEntity, draft: TitrationInspectionDraft): boolean {
  const next = draft.changes[0].replacement.value, value = task.value;
  const now = inspectionTimestamp(task, draft.payload.now_ms, valid => { if (!valid) throw new TitrationInspectionError(); });
  const progress_seq = value.progress_seq + (sameValue(value.progress, next.progress) ? 0 : 1);
  return sameValue(next, { ...value, status: next.status, pause: next.pause, progress: next.progress,
    started_at: value.started_at ?? now, updated_at: now, task_version: value.task_version + 1, progress_seq });
}

function currentInspectionMatches(task: SimulationTaskEntity, device: SimulationDeviceEntity, draft: TitrationInspectionDraft): boolean {
  const captured = ValidatedTaskDefinition.capture(task);
  if (!captured) return false;
  const { definition } = captured, action = definition.plan.move_list[task.value.action_index];
  if (action?.action !== ActionType.Titrate) return false;
  const progress = inspectionStartProgress(task, definition, draft.payload);
  if (progress.action_id !== draft.correlation.action_id || !taskFieldsMatch(task, draft)) return false;
  requireInitialTitrationBudget(task, definition, progress);
  fixedTitrationProject(definition, action);
  return matchesInspectionResult(draft, progress, device, inspectTransferResidue({ definition, device, action }));
}

export function titrationInspectionMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, draft: TitrationInspectionDraft): boolean {
  const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
  if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
  try { return currentInspectionMatches(task, device, draft); }
  catch (error) { if (error instanceof TitrationInspectionError) return false; throw error; }
}
