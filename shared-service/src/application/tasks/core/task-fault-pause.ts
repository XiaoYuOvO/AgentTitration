import { Effect, TerminalCode } from "../../../../../contracts/src/device-results.js";
import type { DeviceUnit } from "../../../../../contracts/src/execution-unit.js";
import { ObservationKind, type SavedDeviceFact } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation, type TaskFaultLockDraft } from "../../../../../contracts/src/task-commit.js";
import { PauseReason, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { immutableCopy } from "../../../domain/collections.js";
import { validLocalTime } from "../actions/local-task-context.js";

export type TaskFaultPauseIdentity = Readonly<{ commit_id: string; pause_id: string; now_ms: number }>;

export function faultPauseReason(unit: DeviceUnit, fact: Pick<SavedDeviceFact, "observation" | "operation_id">) {
  const { observation } = fact;
  if (unit.operation_id !== fact.operation_id || observation.kind !== ObservationKind.Terminal
    || observation.result.operation !== unit.command.operation || observation.result.result_code === TerminalCode.Ok) return null;
  const { result } = observation;
  return result.result_code === TerminalCode.Unknown || result.effect === Effect.Unknown ? PauseReason.DeviceUnknown : PauseReason.DeviceFailure;
}
export function buildTaskFaultPause(task: SimulationTaskEntity, unit: DeviceUnit, fact: SavedDeviceFact,
  { commit_id, pause_id, now_ms }: TaskFaultPauseIdentity): TaskFaultLockDraft | null {
  const { operation_id, event_id } = fact, { value } = task;
  const action_id = value.action_ids[value.action_index];
  const reason = faultPauseReason(unit, fact);
  if (!action_id || reason === null) return null;
  if (!validLocalTime(now_ms) || now_ms < Date.parse(value.updated_at)
    || task.version >= Number.MAX_SAFE_INTEGER || value.task_version >= Number.MAX_SAFE_INTEGER) return null;
  return immutableCopy({ event_type: JournalEventType.TaskControlCommitted, commit_id,
    correlation: { task_id: task.entity_id, action_id, unit_id: unit.unit_id, operation_id,
      communication_generation: fact.originating_communication_generation, pico_request_id: fact.pico_request_id },
    payload: { operation: TaskCommitOperation.Lock, phase: null, action_result: null }, input_event_ids: [event_id], settlement_keys: [],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version,
      replacement: { ...task, version: task.version + 1, value: { ...value, status: TaskStatus.Paused,
        task_version: value.task_version + 1, updated_at: new Date(now_ms).toISOString(),
        pause: { pause_id, action_id, reason, locked: true, reconciliation_id: null, required_items: [], allowed_operations: [] },
      } } }],
  });
}
