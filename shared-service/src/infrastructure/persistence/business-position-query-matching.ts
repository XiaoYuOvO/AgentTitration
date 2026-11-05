import { createHash } from "node:crypto";
import { EntityKind } from "../../../../contracts/src/common.js";
import { DeviceStateOperation } from "../../../../contracts/src/device-state-commit.js";
import type { DeviceStateCommit } from "../../../../contracts/src/device-state-commit.js";
import { NativeOperation } from "../../../../contracts/src/device.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { TaskPositionRefreshDraft } from "../../../../contracts/src/task-position-refresh.js";
import { WaterPositionQueryContext } from "../../application/tasks/water-position-query.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact, PublishedEffectSettlement } from "./business-commit-state.js";
import { deviceStateMatches } from "./business-device-state-matching.js";
import { canonicalJson } from "./canonical-json.js";

type State = Readonly<{ entities: ReadonlyMap<string, SimulationBusinessEntity>; facts: ReadonlyMap<string, DurableFact>; settlements: ReadonlyMap<string, PublishedEffectSettlement> }>;
const hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex");
function owner(fact: DurableFact, draft: TaskPositionRefreshDraft): boolean {
  const source = fact.draft.correlation, identity = draft.correlation;
  return fact.service_instance_id === draft.payload.service_instance_id && source.task_id === identity.task_id && source.action_id === identity.action_id
    && source.unit_id === identity.unit_id && source.operation_id === identity.operation_id
    && source.communication_generation === identity.communication_generation && source.pico_request_id === identity.pico_request_id;
}
function terminalMatches(state: State, draft: TaskPositionRefreshDraft, observed: DurableFact, registered: DurableFact, context: WaterPositionQueryContext): boolean {
  if (observed.draft.event_type !== JournalEventType.DeviceObservation) return false;
  const target = observed.draft.payload;
  return [...state.facts.values()].some(candidate => {
    if (candidate.draft.event_type !== JournalEventType.DeviceObservation || !owner(candidate, draft)) return false;
    const fact = candidate.draft.payload, observation = fact.observation;
    if (observation.kind !== ObservationKind.Terminal) return false;
    return fact.operation_id === target.operation_id && fact.originating_service_instance_id === target.originating_service_instance_id
      && fact.originating_communication_generation === target.originating_communication_generation && fact.observed_communication_generation === target.observed_communication_generation
      && fact.pico_request_id === target.pico_request_id && candidate.receipt.record_seq > registered.receipt.record_seq
      && candidate.receipt.record_seq <= observed.receipt.record_seq && context.matches(target.observation, observation.result);
  });
}
export function positionQueryMatches(state: State, draft: TaskPositionRefreshDraft): boolean {
  try {
    const task = state.entities.get(`task/${draft.changes[0].entity_id}`), device = state.entities.get(`device/${draft.changes[1].entity_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device) return false;
    const anchor = state.settlements.get(singleMemberSettlementKey(draft.payload.position_operation_id, EffectCommitPhase.Settle));
    if (!anchor || !("position_before" in anchor) || anchor.draft.payload.phase !== EffectCommitPhase.Settle
      || anchor.draft.commit_id !== draft.payload.position_commit_id || !sameValue(task, anchor.draft.changes[0].replacement)
      || !sameValue(device, anchor.draft.changes[1].replacement)) return false;
    const observed = state.facts.get(draft.input_event_ids[0]);
    if (!observed || observed.draft.event_type !== JournalEventType.DeviceObservation || !owner(observed, draft)) return false;
    const snapshot = task.value.snapshot;
    const intent = [...state.facts.values()].find(candidate => {
      if (candidate.draft.event_type !== JournalEventType.SendIntent || !owner(candidate, draft)) return false;
      const payload = candidate.draft.payload;
      return candidate.receipt.record_seq > anchor.receipt.record_seq && candidate.receipt.record_seq < observed.receipt.record_seq
        && payload.operation_id === draft.correlation.operation_id && payload.communication_generation === draft.correlation.communication_generation
        && payload.pico_request_id === draft.correlation.pico_request_id && payload.unit_id === draft.correlation.unit_id && payload.command.operation === NativeOperation.State && payload.command.params.resource === draft.payload.resource
        && sameValue(payload.resources, [draft.payload.resource]) && payload.member_effects.length === 0
        && sameValue(payload.reservation_commit_ids, [anchor.draft.commit_id]) && payload.target_operation_id === null
        && sameValue(payload.snapshot_refs, { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) });
    });
    if (!intent) return false;
    const registration = [...state.facts.values()].find(candidate => candidate.draft.event_type === JournalEventType.ProtocolRegistered && owner(candidate, draft)
      && candidate.draft.payload.operation_id === draft.correlation.operation_id && candidate.draft.payload.originating_service_instance_id === draft.payload.service_instance_id
      && candidate.draft.payload.originating_communication_generation === draft.correlation.communication_generation
      && candidate.draft.payload.observed_communication_generation === draft.correlation.communication_generation && candidate.draft.payload.pico_request_id === draft.correlation.pico_request_id
      && candidate.receipt.record_seq > intent.receipt.record_seq && candidate.receipt.record_seq < observed.receipt.record_seq);
    if (!registration) return false;
    const deviceDraft: DeviceStateCommit = { event_type: JournalEventType.DeviceStateCommitted, commit_id: draft.commit_id,
      correlation: { operation_id: draft.correlation.operation_id, communication_generation: draft.correlation.communication_generation, pico_request_id: draft.correlation.pico_request_id },
      input_event_ids: draft.input_event_ids, settlement_keys: [], changes: [draft.changes[1]], payload: { operation: DeviceStateOperation.Observe,
        mock: true, resource: draft.payload.resource, service_instance_id: draft.payload.service_instance_id, communication_generation: draft.payload.communication_generation } };
    if (!deviceStateMatches(state.entities, state.facts, deviceDraft)) return false;
    const context = WaterPositionQueryContext.create({ task, device, now_ms: draft.payload.now_ms });
    if (!terminalMatches(state, draft, observed, registration, context)) return false;
    const expected = context.prepare({ fact: { ...observed.draft.payload, event_id: observed.receipt.event_id }, receipt: observed.receipt },
      { unit_id: draft.correlation.unit_id, commit_id: draft.commit_id, position_operation_id: draft.payload.position_operation_id, position_commit_id: draft.payload.position_commit_id }, draft.correlation);
    return sameValue(expected, draft);
  } catch { return false; }
}
