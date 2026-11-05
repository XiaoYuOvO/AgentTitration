import { WaterStage } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { EntityKind, Uuid } from "../../../../contracts/src/common.js";
import { SimulationTaskEntitySchema } from "../../../../contracts/src/simulation-task.js";
import { AxisDirection } from "../../../../contracts/src/simulation-snapshot.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";
import { nominalVolumeNl } from "../../domain/numeric.js";
import { positionDependencyVersions } from "../actions/transfer-position.js";
import { WaterLifecycleContext } from "./water-lifecycle-context.js";
import { WaterBatchDecisionKind, WaterLifecycleOperation, WaterLifecycleErrorCode as Code,
  requireWaterLifecycle as check, nextWaterLifecycleVersion as next } from "./water-lifecycle-types.js";
import type { WaterBatchDecision, WaterLifecycleInput } from "./water-lifecycle-types.js";

const validId = createValidator(Uuid), validTask = createValidator(SimulationTaskEntitySchema);
function batchIndex(context: WaterLifecycleContext): number {
  const { parent } = context, transfer = parent.transfer_progress;
  if (parent.stage === WaterStage.Inspect) {
    check(transfer === null && parent.delivered_steps === "0" && parent.batch_steps === "0" && parent.batch_index === 0); return 0;
  }
  context.completedBatch();
  return next(parent.batch_index);
}
export function prepareWaterBatch(input: WaterLifecycleInput, node_id: string): WaterBatchDecision {
  const context = WaterLifecycleContext.create(input), { task, parent, device, definition, path } = context;
  check(validId(node_id).valid && node_id !== parent.node_id && node_id !== parent.transfer_progress?.node_id, Code.InvalidIdentity);
  const batch_index = batchIndex(context), remaining = BigInt(parent.total_steps) - BigInt(parent.delivered_steps); check(remaining > 0n);
  const calibration = definition.snapshot.calibrations.SYRINGE, one = nominalVolumeNl(1n, calibration), volume = path.syringe_contents.value.volume_nl;
  const available = BigInt(volume.numerator) * BigInt(one.denominator) / (BigInt(volume.denominator) * BigInt(one.numerator));
  if (available === 0n) return Object.freeze({ kind: WaterBatchDecisionKind.IntakeRequired });
  const profile = definition.snapshot.resource_profiles.SYRINGE, direction = profile.direction;
  const stroke = direction === AxisDirection.Positive ? BigInt(context.position) - BigInt(profile.min_position) : BigInt(profile.max_position) - BigInt(context.position);
  check(stroke > 0n, Code.PreconditionFailed);
  const selected = [remaining, available, BigInt(profile.max_delta), stroke, direction === AxisDirection.Positive ? 2147483648n : 2147483647n].reduce((left, right) => left < right ? left : right);
  check(selected > 0n, Code.PreconditionFailed);
  const progress = { ...parent, stage: WaterStage.Target, node_index: next(parent.node_index), batch_index, batch_steps: selected.toString(),
    dependency_versions: positionDependencyVersions(device), transfer_progress: { stage: TransferStage.Lift, direction: TransferDirection.Dispense,
      location: { kind: TransferLocationKind.Target, tube_id: context.action.target_tube }, selected_steps: selected.toString(), confirmed_steps: "0",
      source_id: context.source.source_id, batch_id: context.source.batch_id, calibration_id: calibration.calibration_id,
      calibration_version: calibration.version, node_id, pending_unit_id: null } };
  const budgets = task.value.budgets.map((budget, index) => index === context.budget_index ? { ...budget, reserved_steps: selected.toString() } : budget);
  const updated = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version), progress_seq: next(task.value.progress_seq),
    updated_at: context.timestamp, budgets, progress } };
  const checked = validTask(updated); check(checked.valid);
  return immutableCopy({ kind: WaterBatchDecisionKind.Prepared, transition: { operation: WaterLifecycleOperation.Prepare, device_id: device.entity_id,
    expected_device_version: device.version, now_ms: context.now_ms, changes: [
      { entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: checked.value },
    ] } });
}
