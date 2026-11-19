import { WaterStage } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { ClientPurpose } from "../../../../contracts/src/common.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import type { TaskBusinessCommit } from "../../../../contracts/src/task-commit.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { checkLocal, LocalTaskTransitionErrorCode as Code, validLocalTime } from "./local-task-context.js";
import { nextPumpVersion as next } from "./water-syringe-motion.js";

type Control = Extract<TaskBusinessCommit, { event_type: JournalEventType.TaskControlCommitted }>;
export function waterIntakeUnit(task: SimulationTaskEntity) {
  const { progress, inflight_unit: unit } = task.value;
  if (progress?.action !== ActionType.Water || progress.stage !== WaterStage.Aspirate || progress.transfer_progress?.stage !== TransferStage.Pump) return null;
  if (unit?.kind !== ExecutionUnitKind.Device || unit.command.operation !== NativeOperation.PumpMove || unit.command.params.pump !== DeviceResource.Syringe) return null;
  return progress.pending_unit_id === unit.unit_id && progress.transfer_progress.pending_unit_id === unit.unit_id ? unit : null;
}
function cancelling(task: SimulationTaskEntity, now: string): SimulationTaskEntity {
  return { ...task, version: next(task.version), value: { ...task.value, status: TaskStatus.Cancelling,
    task_version: next(task.value.task_version), cancel_intent: true, updated_at: now } };
}
export function waterIntakeCancellationMatches(reserved: SimulationTaskEntity, current: SimulationTaskEntity): boolean {
  const now = Date.parse(current.value.updated_at);
  return current.value.status === TaskStatus.Cancelling && validLocalTime(now) && now >= Date.parse(reserved.value.updated_at)
    && sameValue(current, cancelling(reserved, current.value.updated_at));
}
export function prepareWaterIntakeCancel(task: SimulationTaskEntity, expected_task_version: number, identity: Readonly<{
  correlation: Correlation & { operation_id: string }; commit_id: string; now_ms: number;
}>): Control {
  const { correlation, commit_id, now_ms } = identity, { value } = task;
  checkLocal(value.task_version === expected_task_version, Code.VersionConflict);
  const unit = waterIntakeUnit(task), action_id = value.action_ids[value.action_index];
  checkLocal(unit !== null && action_id !== undefined && value.status === TaskStatus.Running && !value.cancel_intent && value.pause === null, Code.InvalidState);
  const { purpose, session_id, request_id, operation_id } = correlation;
  checkLocal((purpose === ClientPurpose.Management || purpose === ClientPurpose.Mcp) && session_id !== undefined && request_id !== undefined, Code.InvalidOperation);
  checkLocal(validLocalTime(now_ms) && now_ms >= Date.parse(value.updated_at), Code.InvalidTime);
  return immutableCopy({ event_type: JournalEventType.TaskControlCommitted, commit_id,
    correlation: { purpose, session_id, request_id, operation_id, action_id, task_id: task.entity_id, unit_id: unit.unit_id },
    payload: { operation: TaskCommitOperation.Cancel, phase: null, action_result: null }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version,
      replacement: cancelling(task, new Date(now_ms).toISOString()) }],
  });
}
