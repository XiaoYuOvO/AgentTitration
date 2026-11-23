import { DropwiseStage } from "../../../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import { EntityKind, Uuid } from "../../../../../../contracts/src/common.js";
import type { SimulationEntityChange } from "../../../../../../contracts/src/simulation-commit.js";
import { SimulationTaskEntitySchema } from "../../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { requireDropwiseIntake as check, DropwiseIntakeErrorCode as Code } from "../../../actions/dropwise/index.js";
import { nextDropwiseIntakeVersion as next } from "./dropwise-intake-context.js";
import { DropwiseTargetContext } from "./dropwise-target-context.js";
import type { DropwiseTargetInput } from "./dropwise-target-context.js";

export type DropwiseTargetPreparation = Readonly<{ device_id: string; expected_device_version: number; now_ms: number;
  changes: readonly [Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>] }>;
const validId = createValidator(Uuid), validTask = createValidator(SimulationTaskEntitySchema);
export function prepareDropwiseTarget(input: DropwiseTargetInput, node_id: string): DropwiseTargetPreparation {
  const context = DropwiseTargetContext.create(input), { task, device, actionProgress, source, target, definition } = context;
  check(validId(node_id).valid && node_id !== actionProgress.node_id && node_id !== actionProgress.transfer_progress?.node_id, Code.InvalidIdentity);
  const selected_steps = context.selected_steps.toString(), calibration = definition.snapshot.calibrations.SYRINGE;
  const progress = { ...actionProgress, stage: DropwiseStage.Target, node_index: next(actionProgress.node_index), dependency_versions: context.dependencies(),
    transfer_progress: { stage: TransferStage.Lift, direction: TransferDirection.Dispense, location: target.location,
      selected_steps, confirmed_steps: "0", source_id: source.source_id, batch_id: source.batch_id, calibration_id: calibration.calibration_id,
      calibration_version: calibration.version, node_id, pending_unit_id: null } };
  const budgets = task.value.budgets.map((budget, index) => index === context.budget_index ? { ...budget, reserved_steps: selected_steps } : budget);
  const updated = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version), progress_seq: next(task.value.progress_seq),
    updated_at: context.timestamp, progress, budgets } };
  const checked = validTask(updated); check(checked.valid);
  return immutableCopy({ device_id: device.entity_id, expected_device_version: device.version, now_ms: context.now_ms,
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: checked.value }] });
}
