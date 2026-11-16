import { StartupInspectionCommitSchema, StartupLifecycleOperation } from "../../../../contracts/src/startup-lifecycle-commit.js";
import type { StartupInspectionCommit } from "../../../../contracts/src/startup-lifecycle-commit.js";
import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskAllowedOperation, TaskStatus } from "../../../../contracts/src/task-state.js";
import type { TaskPause } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { initialStartupProgress, requireStartupInspection as check } from "../actions/startup-inspection-context.js";
import type { StartupInspectionInput } from "../actions/startup-inspection-context.js";
import { inspectStartup } from "../actions/startup-inspection.js";
import type { StartupInspectionDecision } from "../actions/startup-inspection.js";

export type StartupInspectionCommitIdentity = Readonly<{ commit_id: string; operation_id: string; parent_node_id: string; pause_id: string; correlation: Correlation }>;
const validCommit = createValidator(StartupInspectionCommitSchema);
function next(value: number): number { check(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER); return value + 1; }
function timestamp(task: SimulationTaskEntity, now_ms: number): string {
  const created = Date.parse(task.value.created_at), updated = Date.parse(task.value.updated_at), started = task.value.started_at, now = new Date(now_ms);
  check(Number.isSafeInteger(now_ms) && Number.isFinite(now.getTime()) && created <= updated && updated <= now_ms);
  check(started === null || (created <= Date.parse(started) && Date.parse(started) <= updated)); return now.toISOString();
}
function runningTask(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, node_id: string, now: string): SimulationTaskEntity {
  const value = task.value, progress = initialStartupProgress(definition, node_id);
  check(value.action_index === 0 && (value.status === TaskStatus.Accepted || value.status === TaskStatus.Running));
  check(value.pause === null && value.inflight_unit === null && !value.cancel_intent && value.finished_at === null
    && value.budgets.every(budget => budget.used_steps === "0" && budget.reserved_steps === "0"));
  if (value.status === TaskStatus.Accepted) check(value.started_at === null && value.progress === null);
  else check(value.started_at !== null && (value.progress === null || sameValue(value.progress, progress)));
  return { ...task, value: { ...value, status: TaskStatus.Running, started_at: value.started_at ?? now, progress } };
}
function pause(decision: Extract<StartupInspectionDecision, { kind: ActionDecisionKind.Pause }>, pause_id: string): TaskPause {
  const fields = { pause_id, action_id: decision.next_progress.action_id, reason: decision.reason, required_items: [], reconciliation_id: null };
  return decision.locked ? { ...fields, locked: true, allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] }
    : { ...fields, locked: false, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] };
}
export function prepareStartupInspectionCommit(input: StartupInspectionInput, identity: StartupInspectionCommitIdentity): StartupInspectionCommit {
  const definition = ValidatedTaskDefinition.create(input.task); check(definition !== undefined);
  const task = definition.current(input.task); check(task !== undefined);
  const now = timestamp(task, input.now_ms), running = runningTask(task, definition, identity.parent_node_id, now);
  const decision = inspectStartup({ task: running, device: input.device, now_ms: input.now_ms }, definition);
  const paused = decision.kind === ActionDecisionKind.Pause ? pause(decision, identity.pause_id) : null;
  const result = decision.kind === ActionDecisionKind.Pause ? null : { schema_version: 1, completed_at: now, progress: decision.next_progress, evidence_ids: [] };
  const last = definition.plan.move_list.length === 1, action_index = paused === null && !last ? 1 : 0;
  const progress = paused === null && !last ? null : decision.next_progress;
  const progressed = action_index !== task.value.action_index || !sameValue(progress, task.value.progress);
  const { unit_id: _unit, communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = identity.correlation;
  const checked = validCommit({ event_type: JournalEventType.StartupLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: task.entity_id, action_id: decision.next_progress.action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [],
    payload: { operation: StartupLifecycleOperation.Inspect, action_result: result, device_id: input.device.entity_id,
      expected_device_version: input.device.version, parent_node_id: identity.parent_node_id, pause_id: identity.pause_id, now_ms: input.now_ms },
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: { ...task, version: next(task.version), value: {
      ...running.value, status: paused !== null ? TaskStatus.Paused : last ? TaskStatus.Succeeded : TaskStatus.Running,
      pause: paused, progress, action_index, finished_at: paused === null && last ? now : null, updated_at: now,
      task_version: next(task.value.task_version), progress_seq: progressed ? next(task.value.progress_seq) : task.value.progress_seq,
    } } }] });
  check(checked.valid); return immutableCopy(checked.value);
}
