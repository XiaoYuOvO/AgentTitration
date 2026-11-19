import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessCommit, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { prepareUvTaskControl } from "../../application/tasks/uv-task-control.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { prepareUvFaultPause } from "../../application/tasks/uv-fault-pause.js";
import type { UvControlCommit } from "../../application/tasks/uv-task-control.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";

export function hasTaskUnitRegistration(facts: ReadonlyMap<string, DurableFact>, task: SimulationTaskEntity, service_instance_id?: string): boolean {
  const unit = task.value.inflight_unit;
  if (unit?.kind !== ExecutionUnitKind.Device && unit?.kind !== ExecutionUnitKind.Parallel) return false;
  for (const fact of facts.values()) {
    if (fact.draft.event_type !== JournalEventType.ProtocolRegistered) continue;
    if (service_instance_id !== undefined && fact.service_instance_id !== service_instance_id) continue;
    const { correlation, payload } = fact.draft;
    if (correlation.task_id === task.entity_id && correlation.action_id === task.value.action_ids[task.value.action_index]
      && correlation.unit_id === unit.unit_id && payload.operation_id === unit.operation_id) return true;
  }
  return false;
}

function faultMatches(facts: ReadonlyMap<string, DurableFact>, task: SimulationTaskEntity, draft: UvControlCommit): boolean {
  const observation = facts.get(draft.input_event_ids[0] ?? "");
  const pause_id = draft.changes[0].replacement.value.pause?.pause_id;
  if (observation?.draft.event_type !== JournalEventType.DeviceObservation || !pause_id) return false;
  const { payload, correlation } = observation.draft;
  if (correlation.task_id !== task.entity_id || correlation.unit_id !== task.value.inflight_unit?.unit_id
    || correlation.action_id !== task.value.action_ids[task.value.action_index]) return false;
  if (!registeredBefore(facts, observation)) return false;
  return sameValue(draft, prepareUvFaultPause(task, { ...payload, event_id: observation.receipt.event_id }, {
    pause_id, commit_id: draft.commit_id, now_ms: Date.parse(draft.changes[0].replacement.value.updated_at),
  }));
}

function registeredBefore(facts: ReadonlyMap<string, DurableFact>, observation: DurableFact): boolean {
  const { payload, correlation } = observation.draft;
  for (const fact of facts.values()) {
    if (fact.draft.event_type !== JournalEventType.ProtocolRegistered || fact.receipt.record_seq >= observation.receipt.record_seq) continue;
    if (fact.draft.payload.operation_id === payload.operation_id && fact.draft.correlation.unit_id === correlation.unit_id
      && fact.draft.correlation.task_id === correlation.task_id && fact.service_instance_id === observation.service_instance_id
      && fact.draft.payload.originating_communication_generation === correlation.communication_generation
      && fact.draft.payload.pico_request_id === correlation.pico_request_id) return true;
  }
  return false;
}

export function uvControlMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, facts: ReadonlyMap<string, DurableFact>, draft: SimulationBusinessCommit): boolean {
  if (draft.event_type !== JournalEventType.TaskControlCommitted) return true;
  const [change] = draft.changes, task = entities.get(`task/${change.entity_id}`);
  const { operation: kind } = draft.payload;
  if (task?.entity_kind !== EntityKind.Task || task.value.plan.move_list[task.value.action_index]?.action !== ActionType.Uv)
    return kind !== TaskCommitOperation.Lock;
  if (kind === TaskCommitOperation.Lock) return faultMatches(facts, task, draft);
  const expected_task_version = task.value.task_version;
  if (kind === TaskCommitOperation.Advance || (task.value.inflight_unit !== null && !hasTaskUnitRegistration(facts, task))) return false;
  const pause_id = change.replacement.value.pause?.pause_id;
  if (kind === TaskCommitOperation.Pause && pause_id === undefined) return false;
  try {
    const operation = kind === TaskCommitOperation.Pause ? { kind, expected_task_version, pause_id: pause_id! } : { kind, expected_task_version };
    const { purpose, session_id, request_id, operation_id } = draft.correlation;
    if (purpose === undefined || session_id === undefined || request_id === undefined) return false;
    return sameValue(draft, prepareUvTaskControl(task, operation, {
      commit_id: draft.commit_id, now_ms: Date.parse(change.replacement.value.updated_at), correlation: { purpose, session_id, request_id, operation_id },
    }));
  } catch { return false; }
}
