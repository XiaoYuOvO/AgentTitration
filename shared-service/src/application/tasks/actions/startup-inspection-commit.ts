import { StartupInspectionDraftSchema, StartupLifecycleOperation } from "../../../../../contracts/src/startup-lifecycle-commit.js";
import type { StartupInspectionDraft } from "../../../../../contracts/src/startup-lifecycle-commit.js";
import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import { EntityKind } from "../../../../../contracts/src/common.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { TaskPause } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { requireStartupInspection as check } from "../../actions/startup-inspection-context.js";
import { nextStartupVersion as next, StartupTaskContext } from "./startup-task-context.js";
import type { StartupInspectionInput } from "../../actions/startup-inspection-context.js";
import { inspectStartup } from "../../actions/startup-inspection.js";
import type { StartupInspectionDecision } from "../../actions/startup-inspection.js";

export type StartupInspectionCommitIdentity = Readonly<{ commit_id: string; operation_id: string; parent_node_id: string; pause_id: string; correlation: Correlation }>;
const validCommit = createValidator(StartupInspectionDraftSchema);
export function startupPause(action_id: string, reason: PauseReason.DeviceNotReady | PauseReason.DeviceUnknown, pause_id: string): TaskPause {
  const fields = { pause_id, action_id, reason, required_items: [], reconciliation_id: null };
  return reason === PauseReason.DeviceUnknown ? { ...fields, locked: true, allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] }
    : { ...fields, locked: false, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] };
}
function inspectionFields(task: StartupTaskContext["task"], decision: StartupInspectionDecision, pause_id: string, now: string) {
  const paused = decision.kind === ActionDecisionKind.Pause ? startupPause(decision.next_progress.action_id, decision.reason, pause_id) : null;
  const result = decision.kind === ActionDecisionKind.Pause ? null : { schema_version: 1, completed_at: now, progress: decision.next_progress, evidence_ids: [] };
  const last = task.value.plan.move_list.length === 1, action_index = paused === null && !last ? 1 : 0;
  const progress = paused === null && !last ? null : decision.next_progress;
  const progressed = action_index !== task.value.action_index || !sameValue(progress, task.value.progress);
  return { paused, result, last, action_index, progress, progressed };
}
export function prepareStartupInspectionCommit(input: StartupInspectionInput, identity: StartupInspectionCommitIdentity, legacy = false): StartupInspectionDraft {
  const { definition, task, running, now } = StartupTaskContext.create(input, identity.parent_node_id);
  const decision = inspectStartup({ task: running, device: input.device, now_ms: input.now_ms }, definition, legacy);
  const { paused, result, last, action_index, progress, progressed } = inspectionFields(task, decision, identity.pause_id, now);
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validCommit({ event_type: JournalEventType.StartupLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: task.entity_id, action_id: decision.next_progress.action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [],
    payload: { operation: StartupLifecycleOperation.Inspect, ...(legacy ? {} : { preparation_version: 1 }), action_result: result, device_id: input.device.entity_id,
      expected_device_version: input.device.version, parent_node_id: identity.parent_node_id, pause_id: identity.pause_id, now_ms: input.now_ms },
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: { ...task, version: next(task.version), value: {
      ...running.value, status: paused !== null ? TaskStatus.Paused : last ? TaskStatus.Succeeded : TaskStatus.Running,
      pause: paused, progress, action_index, finished_at: paused === null && last ? now : null, updated_at: now,
      task_version: next(task.value.task_version), progress_seq: progressed ? next(task.value.progress_seq) : task.value.progress_seq,
    } } }] });
  check(checked.valid); return immutableCopy(checked.value);
}
