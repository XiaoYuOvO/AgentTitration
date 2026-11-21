import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../../contracts/src/task-commit.js";
import type { TaskBusinessDraft } from "../../../../../contracts/src/task-commit.js";
import type { LocalTaskOperation } from "../../../../../contracts/src/task-runtime-schema.js";
import { PauseReason, TaskAllowedOperation, TaskRequirementKind, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { immutableCopy } from "../../../domain/collections.js";
import { checkLocal, LocalTaskTransitionErrorCode as Code, validLocalTime } from "../actions/local-task-context.js";
import { nextPumpVersion as next } from "../primitives/water-syringe-motion.js";

type Operation = Extract<LocalTaskOperation, { kind: TaskCommitOperation.Pause | TaskCommitOperation.Cancel }>;
type Identity = Readonly<{ commit_id: string; correlation: Correlation & { operation_id: string }; now_ms: number }>;

export function idleTitrationWindow({ value }: SimulationTaskEntity) {
  const { progress } = value;
  if (value.status !== TaskStatus.Running || value.pause !== null || value.cancel_intent || value.inflight_unit !== null) return null;
  if (progress?.action !== ActionType.Titrate || progress.stage !== TitrationStage.Vision || progress.completed || progress.dose_epoch === null) return null;
  if (progress.pending_unit_id !== null || progress.active_segment !== null || progress.reserved_steps !== "0") return null;
  return value.budgets.every(budget => budget.reserved_steps === "0") ? progress : null;
}

export function prepareTitrationWindowControl(task: SimulationTaskEntity, operation: Operation, identity: Identity):
  Extract<TaskBusinessDraft, { event_type: JournalEventType.TaskControlCommitted }> {
  const { value } = task, { commit_id, correlation, now_ms } = identity;
  checkLocal(value.task_version === operation.expected_task_version, Code.VersionConflict);
  const progress = idleTitrationWindow(task);
  checkLocal(progress !== null && progress.action_id === value.action_ids[value.action_index], Code.InvalidState);
  checkLocal(validLocalTime(now_ms) && now_ms >= Date.parse(value.updated_at), Code.InvalidTime);
  const now = new Date(now_ms).toISOString(), cancelled = operation.kind === TaskCommitOperation.Cancel;
  const pause = cancelled ? null : { pause_id: operation.pause_id, action_id: progress.action_id, reconciliation_id: null,
    locked: false as const, reason: PauseReason.ManualPause as const,
    allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] as const,
    required_items: [{ kind: TaskRequirementKind.VisionReady as const, vision_session_id: progress.vision_session_id }],
  };
  return immutableCopy({ event_type: JournalEventType.TaskControlCommitted, commit_id,
    correlation: { ...correlation, task_id: task.entity_id, action_id: progress.action_id },
    payload: { operation: operation.kind, phase: null, action_result: null }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version,
      replacement: { ...task, version: next(task.version), value: { ...value, status: cancelled ? TaskStatus.Cancelled : TaskStatus.Paused,
        task_version: next(value.task_version), progress_seq: next(value.progress_seq), pause, cancel_intent: cancelled,
        updated_at: now, finished_at: cancelled ? now : null, progress: { ...progress, dose_epoch: null } } } }],
  });
}
