import { WaterStage } from "../../../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import { EntityKind, Uuid } from "../../../../../../contracts/src/common.js";
import type { SimulationEntityChange } from "../../../../../../contracts/src/simulation-commit.js";
import { SimulationTaskEntitySchema } from "../../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { WaterIntakeContext } from "./water-intake-context.js";
import type { WaterIntakeInput } from "./water-intake-context.js";
import { requireWaterLifecycle as check, nextWaterLifecycleVersion as next, WaterLifecycleErrorCode as Code } from "../../../actions/water/index.js";

export enum WaterIntakeOperation { Prepare = "prepare" }
export type WaterIntakePreparation = Readonly<{ operation: WaterIntakeOperation.Prepare; device_id: string; expected_device_version: number;
  inventory_id: string; expected_inventory_version: number; now_ms: number;
  changes: readonly [Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>] }>;
const validId = createValidator(Uuid), validTask = createValidator(SimulationTaskEntitySchema);
export function prepareWaterIntake(input: WaterIntakeInput, node_id: string): WaterIntakePreparation {
  const context = WaterIntakeContext.create(input), { lifecycle, inventory } = context, { task, actionProgress, source, device, definition } = lifecycle;
  check(validId(node_id).valid && node_id !== actionProgress.node_id && node_id !== actionProgress.transfer_progress?.node_id, Code.InvalidIdentity);
  const calibration = definition.snapshot.calibrations.SYRINGE, selected_steps = context.selected_steps.toString();
  const progress = { ...actionProgress, stage: WaterStage.Source, node_index: next(actionProgress.node_index), batch_index: context.batch_index, batch_steps: selected_steps,
    dependency_versions: context.dependencies(), transfer_progress: { stage: TransferStage.Lift, direction: TransferDirection.Aspirate,
      location: { kind: TransferLocationKind.Source, source_id: source.source_id }, selected_steps, confirmed_steps: "0", source_id: source.source_id,
      batch_id: source.batch_id, calibration_id: calibration.calibration_id, calibration_version: calibration.version, node_id, pending_unit_id: null } };
  const updated = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version), progress_seq: next(task.value.progress_seq),
    updated_at: lifecycle.timestamp, progress } };
  const checked = validTask(updated); check(checked.valid);
  return immutableCopy({ operation: WaterIntakeOperation.Prepare, device_id: device.entity_id, expected_device_version: device.version,
    inventory_id: inventory.entity_id, expected_inventory_version: inventory.version, now_ms: lifecycle.now_ms, changes: [
      { entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: checked.value },
    ] });
}
