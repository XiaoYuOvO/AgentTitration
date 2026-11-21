import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { EntityKind, Uuid } from "../../../../../contracts/src/common.js";
import type { SimulationEntityChange } from "../../../../../contracts/src/simulation-commit.js";
import { SimulationTaskEntitySchema } from "../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { RefillStage } from "../../../../../contracts/src/titration-progress.js";
import { immutableCopy } from "../../../domain/collections.js";
import { requireTitrationIntake as check, nextTitrationIntakeVersion as next, TitrationIntakeErrorCode as Code } from "./titration-intake-context.js";
import { TitrationTargetContext } from "./titration-target-context.js";
import type { TitrationTargetInput } from "./titration-target-context.js";

export type TitrationTargetPreparation = Readonly<{ device_id: string; expected_device_version: number; now_ms: number;
  changes: readonly [Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>] }>;
const validId = createValidator(Uuid), validTask = createValidator(SimulationTaskEntitySchema);
export function prepareTitrationTarget(input: TitrationTargetInput, node_id: string): TitrationTargetPreparation {
  const context = TitrationTargetContext.create(input), { task, device, actionProgress, source, target, definition } = context;
  check(validId(node_id).valid && node_id !== actionProgress.node_id && node_id !== actionProgress.transfer_progress?.node_id, Code.InvalidIdentity);
  const calibration = definition.snapshot.calibrations.SYRINGE;
  const progress = { ...actionProgress, stage: actionProgress.stage === TitrationStage.Refill ? TitrationStage.Refill : TitrationStage.Target,
    refill_stage: actionProgress.stage === TitrationStage.Refill ? RefillStage.Target : actionProgress.refill_stage,
    node_index: next(actionProgress.node_index), dependency_versions: context.dependencies(),
    transfer_progress: { stage: TransferStage.Lift, direction: TransferDirection.Dispense, location: target.location,
      selected_steps: "0", confirmed_steps: "0", source_id: source.source_id, batch_id: source.batch_id, calibration_id: calibration.calibration_id,
      calibration_version: calibration.version, node_id, pending_unit_id: null } };
  const updated = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version), progress_seq: next(task.value.progress_seq),
    updated_at: context.timestamp, progress } };
  const checked = validTask(updated); check(checked.valid);
  return immutableCopy({ device_id: device.entity_id, expected_device_version: device.version, now_ms: context.now_ms,
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: checked.value }] });
}
