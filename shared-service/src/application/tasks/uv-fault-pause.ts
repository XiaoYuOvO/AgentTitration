import { NativeOperation } from "../../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import type { SavedDeviceFact } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import type { TaskFaultLockCommit } from "../../../../contracts/src/task-commit.js";
import { PauseReason, TaskStatus } from "../../../../contracts/src/task-state.js";
import { immutableCopy } from "../../domain/collections.js";
import { validLocalTime } from "./local-task-context.js";
import { uvActiveUnit, uvSettlementStatus } from "./uv-task-control.js";
import { nextUvVersion } from "./uv-task-reserve.js";

export function prepareUvFaultPause(task: SimulationTaskEntity, fact: SavedDeviceFact, identity: Readonly<{
  commit_id: string; pause_id: string; now_ms: number;
}>): TaskFaultLockCommit | null {
  const { observation, operation_id, event_id } = fact, value = task.value;
  const unit = uvActiveUnit(value), action_id = value.action_ids[value.action_index];
  if (!unit || !action_id || unit.operation_id !== operation_id || uvSettlementStatus(value, action_id) === null) return null;
  if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.PumpMove
    || observation.result.result_code === TerminalCode.Ok) return null;
  const { now_ms, pause_id, commit_id } = identity;
  if (!validLocalTime(now_ms) || now_ms < Date.parse(value.updated_at)) return null;
  const { result } = observation;
  const reason = result.result_code === TerminalCode.Unknown || result.effect === Effect.Unknown ? PauseReason.DeviceUnknown : PauseReason.DeviceFailure;
  return immutableCopy({ event_type: JournalEventType.TaskControlCommitted, commit_id,
    correlation: { task_id: task.entity_id, action_id, unit_id: unit.unit_id, operation_id,
      communication_generation: fact.originating_communication_generation, pico_request_id: fact.pico_request_id },
    payload: { operation: TaskCommitOperation.Lock, phase: null, action_result: null }, input_event_ids: [event_id], settlement_keys: [],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version,
      replacement: { ...task, version: nextUvVersion(task.version), value: { ...value, status: TaskStatus.Paused,
        task_version: nextUvVersion(value.task_version), updated_at: new Date(now_ms).toISOString(),
        pause: { pause_id, action_id, reason, locked: true, reconciliation_id: null, required_items: [], allowed_operations: [] },
      } } }],
  });
}
