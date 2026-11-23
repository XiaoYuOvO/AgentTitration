import type { ActiveAddProgress } from "../../../../domain/active-action-progress.js";
import { AddStage } from "../../../../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy, TransferLocationKind } from "../../../../../../contracts/src/action-subprogress.js";
import { EntityKind, Uuid } from "../../../../../../contracts/src/common.js";
import { SimulationTaskEntitySchema } from "../../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { TransferLocationError } from "../../../../domain/transfer-location.js";
import { AddBatchContext } from "./add-batch-context.js";
import type { AddBatchInput } from "./add-batch-context.js";
import { AddIntakeError, AddIntakeErrorCode as Code, requireAddIntake as check, nextAddIntakeVersion as next } from "../../../actions/add/index.js";
import type { AddTargetPreparation } from "./add-target-preparation.js";

const validId = createValidator(Uuid), validTask = createValidator(SimulationTaskEntitySchema);
function postClean(context: AddBatchContext, clean_node_id: string | null): ActiveAddProgress["clean_progress"] {
  if (context.post_clean_count === 0) { check(clean_node_id === null, Code.InvalidIdentity); return null; }
  const { completed: { progress: actionProgress, transfer, definition } } = context;
  check(clean_node_id !== null && validId(clean_node_id).valid && clean_node_id !== actionProgress.node_id && clean_node_id !== transfer.node_id, Code.InvalidIdentity);
  const waste_id = definition.snapshot.actions.post_clean.waste_id;
  try { definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id }); }
  catch (cause) { if (cause instanceof TransferLocationError) throw new AddIntakeError(Code.PreconditionFailed); throw cause; }
  return { strategy: CleanStrategy.Post, stage: CleanStage.Inspect, cycle_index: 0, cycle_count: context.post_clean_count,
    waste_id, deadline_at: null, node_id: clean_node_id, pending_unit_id: null };
}
export function prepareAddBatchFinish(input: AddBatchInput, clean_node_id: string | null): AddTargetPreparation {
  const context = AddBatchContext.create(input), { completed: { task, device, progress: actionProgress }, remaining } = context;
  const clean_progress = postClean(context, clean_node_id);
  const progress: ActiveAddProgress = { ...actionProgress, stage: remaining > 0n ? AddStage.Source : AddStage.PostClean, node_index: next(actionProgress.node_index),
    batch_index: remaining > 0n ? next(actionProgress.batch_index) : actionProgress.batch_index, batch_steps: "0", transfer_progress: null, clean_progress,
    dependency_versions: context.completed.dependencies() };
  const updated = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version), progress_seq: next(task.value.progress_seq),
    updated_at: context.timestamp, progress } };
  const checked = validTask(updated); check(checked.valid);
  return immutableCopy({ device_id: device.entity_id, expected_device_version: device.version, now_ms: context.now_ms,
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: checked.value }] });
}
