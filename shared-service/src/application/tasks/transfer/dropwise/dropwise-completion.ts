import { completedTransferTarget } from "../../../../domain/water-route.js";
import { DropwiseCompletionDraftSchema, DropwiseLifecycleOperation } from "../../../../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DropwiseCompletionDraft } from "../../../../../../contracts/src/dropwise-lifecycle-commit.js";
import { DropwiseStage } from "../../../../../../contracts/src/action-progress.js";
import { ActionResultSchema } from "../../../../../../contracts/src/action-decision.js";
import { EntityKind, Uuid } from "../../../../../../contracts/src/common.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../../contracts/src/journal-schema.js";
import { CleanSkipBasisKind } from "../../../../../../contracts/src/liquid-path.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../../contracts/src/simulation-device.js";
import { SimulationTaskEntitySchema } from "../../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { DropwiseCompletionContext } from "./dropwise-completion-context.js";
import type { DropwiseCompletionInput } from "./dropwise-completion-context.js";
import { requireDropwiseIntake as check, DropwiseIntakeErrorCode as Code } from "../../../actions/dropwise/index.js";
import { nextDropwiseIntakeVersion as next } from "./dropwise-intake-context.js";

export type DropwiseCompletionIdentity = Readonly<{ commit_id: string; operation_id: string; completion_event_id: string; parent_node_id: string; correlation: Correlation }>;
const validId = createValidator(Uuid), validDevice = createValidator(SimulationDeviceEntitySchema), validTask = createValidator(SimulationTaskEntitySchema);
const validResult = createValidator(ActionResultSchema), validCommit = createValidator(DropwiseCompletionDraftSchema);
function completedDevice(context: DropwiseCompletionContext, event_id: string) {
  const { task, device, path, actionProgress } = context, version = next(path.version);
  const skip_basis = path.skip_basis?.kind === CleanSkipBasisKind.SameSource ? { ...path.skip_basis, liquid_path_version: version } : null;
  const checked = validDevice({ ...device, version: next(device.version), value: { ...device.value, device_state_version: next(device.value.device_state_version),
    liquid_path: { ...path, version, ...(actionProgress.clean_progress && { invalidated_by: null, last_source: null }), last_completed_action: { action: ActionType.Dropwise, action_id: actionProgress.action_id, event_id, ...completedTransferTarget(task.value, version) }, skip_basis,
      evidence_ids: [...new Set([...path.evidence_ids, event_id])] } } });
  check(checked.valid); return checked.value;
}
export function completeDropwiseTaskCommit(input: DropwiseCompletionInput, identity: DropwiseCompletionIdentity): DropwiseCompletionDraft {
  const context = DropwiseCompletionContext.create(input), { task, actionProgress, timestamp } = context;
  check(actionProgress.node_id === identity.parent_node_id && validId(identity.completion_event_id).valid, Code.InvalidIdentity);
  const device = completedDevice(context, identity.completion_event_id);
  const progress = { ...actionProgress, stage: DropwiseStage.Done, completed: true, node_index: next(actionProgress.node_index), dependency_versions: context.dependencies(device) };
  const result = validResult({ schema_version: 1, completed_at: timestamp, progress, evidence_ids: [identity.completion_event_id] }); check(result.valid);
  const last = task.value.action_index === context.definition.plan.move_list.length - 1;
  const updated = validTask({ ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version), progress_seq: next(task.value.progress_seq),
    updated_at: timestamp, status: last ? TaskStatus.Succeeded : TaskStatus.Running, action_index: task.value.action_index + (last ? 0 : 1),
    progress: last ? result.value.progress : null, finished_at: last ? timestamp : null } }); check(updated.valid);
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validCommit({ event_type: JournalEventType.DropwiseLifecycleCommitted, commit_id: identity.commit_id, input_event_ids: [], settlement_keys: [],
    correlation: { ...trace, task_id: task.entity_id, action_id: actionProgress.action_id, operation_id: identity.operation_id },
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: updated.value },
      { entity_kind: EntityKind.Device, entity_id: context.device.entity_id, expected_version: context.device.version, replacement: device }],
    payload: { operation: DropwiseLifecycleOperation.Complete, device_id: context.device.entity_id, expected_device_version: context.device.version,
      parent_node_id: identity.parent_node_id, completion_event_id: identity.completion_event_id, now_ms: context.now_ms, action_result: result.value } });
  check(checked.valid, Code.InvalidIdentity); return immutableCopy(checked.value);
}
