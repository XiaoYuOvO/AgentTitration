import { AddStage } from "../../../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import { EntityKind, Uuid } from "../../../../../../contracts/src/common.js";
import type { SimulationEntityChange } from "../../../../../../contracts/src/simulation-commit.js";
import { SimulationTaskEntitySchema } from "../../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { requireAddIntake as check, nextAddIntakeVersion as next, AddIntakeErrorCode as Code } from "../../../actions/add/index.js";
import { AddTargetContext } from "./add-target-context.js";
import type { AddTargetInput } from "./add-target-context.js";

export type AddTargetPreparation = Readonly<{ device_id: string; expected_device_version: number; now_ms: number;
  changes: readonly [Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>] }>;
const validId = createValidator(Uuid), validTask = createValidator(SimulationTaskEntitySchema);
export function prepareAddTarget(input: AddTargetInput, node_id: string): AddTargetPreparation {
  const context = AddTargetContext.create(input), { intake: { task, device, progress: actionProgress, transfer }, target } = context;
  check(validId(node_id).valid && node_id !== actionProgress.node_id && node_id !== transfer.node_id, Code.InvalidIdentity);
  const progress = { ...actionProgress, stage: AddStage.Target, node_index: next(actionProgress.node_index), dependency_versions: context.intake.dependencies(),
    transfer_progress: { ...transfer, stage: TransferStage.Lift, direction: TransferDirection.Dispense,
      location: target.location,
      selected_steps: actionProgress.batch_steps, confirmed_steps: "0", node_id, pending_unit_id: null } };
  const budgets = task.value.budgets.map((budget, index) => index === context.budget_index ? { ...budget, reserved_steps: actionProgress.batch_steps } : budget);
  const updated = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version), progress_seq: next(task.value.progress_seq),
    updated_at: context.timestamp, progress, budgets } };
  const checked = validTask(updated); check(checked.valid);
  return immutableCopy({ device_id: device.entity_id, expected_device_version: device.version, now_ms: context.now_ms,
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: checked.value }] });
}
