import { pendingTitrationReadiness, pausedForTitrationReadiness } from "../../actions/titration/index.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../../contracts/src/task-commit.js";
import type { TaskBusinessDraft } from "../../../../../contracts/src/task-commit.js";
import { PauseReason, TaskAllowedOperation, TaskRequirementKind, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { immutableCopy } from "../../../domain/collections.js";
import { checkLocal, LocalTaskTransitionErrorCode as Code, validLocalTime } from "../actions/local-task-context.js";
import { nextPumpVersion as next } from "../primitives/water-syringe-motion.js";

type Reason = PauseReason.VisionUnavailable | PauseReason.VisionTimeout;
type Failure = Readonly<{ pause_id: string; reason: Reason }>;
type Identity = Readonly<{ commit_id: string; now_ms: number; correlation: Correlation & { operation_id: string } }>;

export function prepareTitrationReadinessControl(task: SimulationTaskEntity, failure: Failure | null, { commit_id, correlation, now_ms }: Identity):
  Extract<TaskBusinessDraft, { event_type: JournalEventType.TaskControlCommitted }> {
  const { value } = task, actionProgress = pendingTitrationReadiness(task);
  checkLocal(actionProgress !== null, Code.InvalidState);
  checkLocal(failure ? value.status === TaskStatus.Running && value.pause === null : pausedForTitrationReadiness(task), Code.InvalidState);
  checkLocal(validLocalTime(now_ms) && now_ms >= Date.parse(value.updated_at), Code.InvalidTime);
  const pause = failure && { ...failure, locked: false as const, action_id: actionProgress.action_id, reconciliation_id: null,
    allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] as const,
    required_items: [{ kind: TaskRequirementKind.VisionReady as const, vision_session_id: actionProgress.vision_session_id }] };
  return immutableCopy({ event_type: JournalEventType.TaskControlCommitted, commit_id,
    correlation: { ...correlation, task_id: task.entity_id, action_id: actionProgress.action_id },
    payload: { operation: failure ? TaskCommitOperation.Pause : TaskCommitOperation.Resume, phase: null, action_result: null },
    input_event_ids: [], settlement_keys: [], changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version,
      replacement: { ...task, version: next(task.version), value: { ...value, status: failure ? TaskStatus.Paused : TaskStatus.Running,
        pause, updated_at: new Date(now_ms).toISOString(), task_version: next(value.task_version), progress_seq: next(value.progress_seq) } } }] });
}
