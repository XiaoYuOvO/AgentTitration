import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { preparePositionFaultPause } from "../../application/tasks/primitives/position-fault-pause.js";
import { prepareUvFaultPause } from "../../application/tasks/actions/uv-fault-pause.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";

type ControlCommit = Extract<SimulationBusinessDraft, { event_type: JournalEventType.TaskControlCommitted }>;

export function taskFaultMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, facts: ReadonlyMap<string, DurableFact>, draft: ControlCommit): boolean {
  const [change] = draft.changes, task = entities.get(`task/${change.entity_id}`);
  const observation = facts.get(draft.input_event_ids[0] ?? ""), pause_id = change.replacement.value.pause?.pause_id;
  if (task?.entity_kind !== EntityKind.Task || observation?.draft.event_type !== JournalEventType.DeviceObservation || !pause_id) return false;
  const { payload, correlation } = observation.draft;
  if (correlation.task_id !== task.entity_id || correlation.unit_id !== task.value.inflight_unit?.unit_id
    || correlation.action_id !== task.value.action_ids[task.value.action_index]) return false;
  if (!registeredBefore(facts, observation)) return false;
  const prepare = task.value.plan.move_list[task.value.action_index]?.action === ActionType.Uv ? prepareUvFaultPause : preparePositionFaultPause;
  return sameValue(draft, prepare(task, { ...payload, event_id: observation.receipt.event_id }, {
    pause_id, commit_id: draft.commit_id, now_ms: Date.parse(change.replacement.value.updated_at),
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
