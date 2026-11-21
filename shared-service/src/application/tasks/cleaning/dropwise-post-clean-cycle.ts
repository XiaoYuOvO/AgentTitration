import { DropwiseLifecycleOperation, DropwisePostCleanCycleDraftSchema } from "../../../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DropwisePostCleanCycleDraft } from "../../../../../contracts/src/dropwise-lifecycle-commit.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { requireDropwiseIntake as check } from "../transfer/dropwise-intake-context.js";
import { DropwisePostCleanCycleContext } from "./dropwise-post-clean-cycle-context.js";
import type { DropwisePostCleanCycleInput } from "./dropwise-post-clean-cycle-context.js";
import { updatedSyringeTask } from "../primitives/water-syringe-motion.js";

export type DropwisePostCleanCycleIdentity = Readonly<{ commit_id: string; operation_id: string; parent_node_id: string; clean_node_id: string; correlation: Correlation }>;
const validate = createValidator(DropwisePostCleanCycleDraftSchema);
export function prepareDropwisePostCleanCycleCommit(input: DropwisePostCleanCycleInput, identity: DropwisePostCleanCycleIdentity): DropwisePostCleanCycleDraft {
  const context = DropwisePostCleanCycleContext.create(input), { before: { task, device, progress, clean }, inventory } = context;
  check(progress.node_id === identity.parent_node_id && clean.node_id === identity.clean_node_id);
  const next = { ...progress, node_index: progress.node_index + 1, dependency_versions: context.dependencies(),
    clean_progress: { ...clean, cycle_index: clean.cycle_index + 1, stage: CleanStage.IntakeValve } };
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validate({ event_type: JournalEventType.DropwiseLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: task.entity_id, action_id: progress.action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: updatedSyringeTask(task, next, null, input.now_ms) }],
    payload: { operation: DropwiseLifecycleOperation.ContinuePostClean, action_result: null, device_id: device.entity_id, expected_device_version: device.version,
      inventory_id: inventory.entity_id, expected_inventory_version: inventory.version, parent_node_id: identity.parent_node_id, clean_node_id: identity.clean_node_id, now_ms: input.now_ms } });
  check(checked.valid); return immutableCopy(checked.value);
}
