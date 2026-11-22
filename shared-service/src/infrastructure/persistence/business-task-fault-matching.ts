import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { positionFaultUnit } from "../../application/tasks/primitives/position-fault-pause.js";
import { uvFaultUnit } from "../../application/tasks/actions/uv-fault-pause.js";
import { faultPauseReason } from "../../application/tasks/core/task-fault-pause.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";
import { controlFieldsMatch } from "./business-task-control-fields.js";

type ControlCommit = Extract<SimulationBusinessDraft, { event_type: JournalEventType.TaskControlCommitted }>;

export function taskFaultMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, facts: ReadonlyMap<string, DurableFact>, draft: ControlCommit): boolean {
  const [change] = draft.changes, task = entities.get(`task/${change.entity_id}`);
  const observation = facts.get(draft.input_event_ids[0] ?? "");
  if (task?.entity_kind !== EntityKind.Task || observation?.draft.event_type !== JournalEventType.DeviceObservation) return false;
  return faultObservationMatches(task, draft, observation.draft) && registeredBefore(facts, observation);
}

function faultObservationMatches(task: SimulationTaskEntity, draft: ControlCommit, fact: Extract<DurableFact["draft"], { event_type: JournalEventType.DeviceObservation }>): boolean {
  const action_id = task.value.action_ids[task.value.action_index], { payload, correlation } = fact;
  const unit = task.value.plan.move_list[task.value.action_index]?.action === ActionType.Uv ? uvFaultUnit(task) : positionFaultUnit(task);
  if (!unit || !action_id) return false;
  if (correlation.task_id !== task.entity_id || correlation.unit_id !== unit.unit_id || correlation.action_id !== action_id) return false;
  const reason = faultPauseReason(unit, payload);
  return reason !== null && sameValue(draft.correlation, { task_id: task.entity_id, action_id, unit_id: unit.unit_id,
    operation_id: unit.operation_id, communication_generation: payload.originating_communication_generation, pico_request_id: payload.pico_request_id })
    && lockedTaskMatches(task, draft.changes[0].replacement, reason, action_id);
}

function lockedTaskMatches(task: SimulationTaskEntity, next: SimulationTaskEntity, reason: NonNullable<ReturnType<typeof faultPauseReason>>, action_id: string): boolean {
  const { pause, status, cancel_intent, finished_at } = next.value;
  return status === TaskStatus.Paused && cancel_intent === task.value.cancel_intent && finished_at === task.value.finished_at
    && pause !== null && sameValue(pause, { pause_id: pause.pause_id, action_id, reason, locked: true,
      reconciliation_id: null, required_items: [], allowed_operations: [] }) && controlFieldsMatch(task, next);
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
