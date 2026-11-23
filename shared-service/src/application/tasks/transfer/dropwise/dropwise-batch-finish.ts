import type { ActiveDropwiseProgress } from "../../../../domain/active-action-progress.js";
import { DropwiseStage } from "../../../../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy, TransferLocationKind } from "../../../../../../contracts/src/action-subprogress.js";
import { EntityKind, Uuid } from "../../../../../../contracts/src/common.js";
import { SimulationTaskEntitySchema } from "../../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../../../../contracts/src/task-state.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { wholeStepsIn } from "../../../../domain/intake-volume.js";
import { nominalVolumeNl, portionSteps } from "../../../../domain/numeric.js";
import { TransferLocationError } from "../../../../domain/transfer-location.js";
import { DropwiseBatchContext } from "./dropwise-batch-context.js";
import type { DropwiseBatchInput } from "./dropwise-batch-context.js";
import { DropwiseIntakeError, DropwiseIntakeErrorCode as Code, requireDropwiseIntake as check } from "../../../actions/dropwise/index.js";
import { nextDropwiseIntakeVersion as next } from "./dropwise-intake-context.js";
import type { DropwiseTargetPreparation } from "./dropwise-target-preparation.js";

const validId = createValidator(Uuid), validTask = createValidator(SimulationTaskEntitySchema);
function postClean(context: DropwiseBatchContext, clean_node_id: string | null): ActiveDropwiseProgress["clean_progress"] {
  if (context.post_clean_count === 0) { check(clean_node_id === null, Code.InvalidIdentity); return null; }
  const { completed: { progress: actionProgress, transfer, definition, device } } = context;
  check(clean_node_id !== null && validId(clean_node_id).valid && clean_node_id !== actionProgress.node_id && clean_node_id !== transfer.node_id, Code.InvalidIdentity);
  check(device.value.liquid_path.syringe_contents.value !== null, Code.PreconditionFailed);
  const waste_id = definition.snapshot.actions.post_clean.waste_id;
  try { definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id }); }
  catch (cause) { if (cause instanceof TransferLocationError) throw new DropwiseIntakeError(Code.PreconditionFailed); throw cause; }
  return { strategy: CleanStrategy.Post, stage: CleanStage.Inspect, cycle_index: 0, cycle_count: context.post_clean_count,
    waste_id, deadline_at: null, node_id: clean_node_id, pending_unit_id: null };
}
function nextProgress(context: DropwiseBatchContext, clean_node_id: string | null): ActiveDropwiseProgress {
  const { completed: { progress: actionProgress, device, definition }, remaining } = context, clean_progress = postClean(context, clean_node_id);
  const base: ActiveDropwiseProgress = { ...actionProgress, node_index: next(actionProgress.node_index), transfer_progress: null, clean_progress, dependency_versions: context.completed.dependencies() };
  if (remaining === 0n) return { ...base, stage: DropwiseStage.PostClean, deadline_at: null };
  if (actionProgress.portion_delivered_steps === actionProgress.portion_steps) {
    const portion_index = next(actionProgress.portion_index);
    return { ...base, stage: DropwiseStage.Interval, portion_index,
      portion_steps: portionSteps(BigInt(actionProgress.total_steps), definition.snapshot.actions.dropwise_portions, portion_index).toString(), portion_delivered_steps: "0" };
  }
  const contents = device.value.liquid_path.syringe_contents.value; check(contents !== null, Code.PreconditionFailed);
  const available = wholeStepsIn(contents.volume_nl, nominalVolumeNl(1n, definition.snapshot.calibrations.SYRINGE));
  return { ...base, stage: available > 0n ? DropwiseStage.Target : DropwiseStage.Source, deadline_at: null,
    batch_index: available > 0n ? actionProgress.batch_index : next(actionProgress.batch_index) };
}
export function prepareDropwiseBatchFinish(input: DropwiseBatchInput, clean_node_id: string | null): DropwiseTargetPreparation {
  const context = DropwiseBatchContext.create(input), { completed: { task, device } } = context, progress = nextProgress(context, clean_node_id);
  const residue = progress.clean_progress !== null && device.value.liquid_path.syringe_contents.value?.volume_nl.numerator !== "0";
  const pause = residue ? { pause_id: progress.clean_progress!.node_id, action_id: progress.action_id,
    reason: PauseReason.ResidueRemaining, locked: false, required_items: [], reconciliation_id: null,
    allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] } : null;
  const updated = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version), progress_seq: next(task.value.progress_seq),
    updated_at: context.timestamp, status: pause ? TaskStatus.Paused : TaskStatus.Running, pause, progress } };
  const checked = validTask(updated); check(checked.valid);
  return immutableCopy({ device_id: device.entity_id, expected_device_version: device.version, now_ms: context.now_ms,
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: checked.value }] });
}
