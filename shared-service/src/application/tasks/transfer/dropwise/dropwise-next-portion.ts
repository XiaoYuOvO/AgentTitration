import { DropwiseStage } from "../../../../../../contracts/src/action-progress.js";
import { EntityKind } from "../../../../../../contracts/src/common.js";
import { SimulationTaskEntitySchema } from "../../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import type { DropwiseBatchInput } from "./dropwise-batch-context.js";
import { requireDropwiseIntake as check } from "../../../actions/dropwise/index.js";
import { nextDropwiseIntakeVersion as next } from "./dropwise-intake-context.js";
import { DropwiseNextPortionContext } from "./dropwise-next-portion-context.js";
import type { DropwiseTargetPreparation } from "./dropwise-target-preparation.js";

const validTask = createValidator(SimulationTaskEntitySchema);
export function prepareDropwiseNextPortion(input: DropwiseBatchInput): DropwiseTargetPreparation {
  const context = DropwiseNextPortionContext.create(input), { task, device, progress: actionProgress } = context;
  const progress = { ...actionProgress, stage: context.stage, node_index: next(actionProgress.node_index),
    batch_index: context.stage === DropwiseStage.Source ? next(actionProgress.batch_index) : actionProgress.batch_index, dependency_versions: context.dependencies() };
  const updated = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version), progress_seq: next(task.value.progress_seq), updated_at: context.timestamp, progress } };
  const checked = validTask(updated); check(checked.valid);
  return immutableCopy({ device_id: device.entity_id, expected_device_version: device.version, now_ms: context.now_ms,
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: checked.value }] });
}
