import { TitrationLifecycleOperation, TitrationCleanCycleDraftSchema } from "../../../../../../contracts/src/titration-lifecycle-commit.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { DropwiseLifecycleOperation, DropwisePostCleanCycleDraftSchema } from "../../../../../../contracts/src/dropwise-lifecycle-commit.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../../../contracts/src/journal-schema.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { requireDropwiseIntake as check } from "../../../actions/dropwise/index.js";
import { DeliveredPostCleanCycleContext } from "./delivered-post-clean-cycle-context.js";
import type { DeliveredPostCleanCycleInput } from "./delivered-post-clean-cycle-context.js";
import { updatedSyringeTask } from "../../primitives/index.js";

export type DeliveredPostCleanCycleIdentity = Readonly<{ commit_id: string; operation_id: string; parent_node_id: string; clean_node_id: string; correlation: Correlation }>;
const validateTitration = createValidator(TitrationCleanCycleDraftSchema);
const validate = createValidator(DropwisePostCleanCycleDraftSchema);
export function prepareDeliveredPostCleanCycleCommit(input: DeliveredPostCleanCycleInput, identity: DeliveredPostCleanCycleIdentity) {
  const context = DeliveredPostCleanCycleContext.create(input), { before: { task, device, progress, clean }, inventory } = context;
  check(progress.node_id === identity.parent_node_id && clean.node_id === identity.clean_node_id);
  const next = { ...progress, node_index: progress.node_index + 1, dependency_versions: context.dependencies(),
    clean_progress: { ...clean, cycle_index: clean.cycle_index + 1, stage: CleanStage.IntakeValve } };
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const candidate = { commit_id: identity.commit_id,
    correlation: { ...trace, task_id: task.entity_id, action_id: progress.action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: updatedSyringeTask(task, next, null, input.now_ms) }],
    payload: { action_result: null, device_id: device.entity_id, expected_device_version: device.version,
      inventory_id: inventory.entity_id, expected_inventory_version: inventory.version, parent_node_id: identity.parent_node_id, clean_node_id: identity.clean_node_id, now_ms: input.now_ms } };
  const checked = progress.action === ActionType.Titrate
    ? validateTitration({ ...candidate, event_type: JournalEventType.TitrationLifecycleCommitted,
      payload: { ...candidate.payload, operation: TitrationLifecycleOperation.ContinuePostClean } })
    : validate({ ...candidate, event_type: JournalEventType.DropwiseLifecycleCommitted,
      payload: { ...candidate.payload, operation: DropwiseLifecycleOperation.ContinuePostClean } });
  check(checked.valid); return immutableCopy(checked.value);
}
