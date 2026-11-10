import { EntityKind } from "../../../../contracts/src/common.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import type { DeviceUnit } from "../../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { CorrelationData } from "../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessEntity, SimulationEffectDraft } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { DurableFact, PublishedEffectSettlement, PublishedSettlement } from "./business-commit-state.js";
import { canonicalJson } from "./canonical-json.js";

type ObservationDraft = Extract<DurableFact["draft"], { event_type: JournalEventType.DeviceObservation }>;
type IntentDraft = Extract<DurableFact["draft"], { event_type: JournalEventType.SendIntent }>;
type EffectIdentity = SimulationEffectDraft["correlation"];
type EffectState = Readonly<{
  entities: ReadonlyMap<string, SimulationBusinessEntity>;
  settlements: ReadonlyMap<string, PublishedEffectSettlement>;
  facts: ReadonlyMap<string, DurableFact>;
}>;

function deviceUnitMatches(unit: DeviceUnit, draft: SimulationEffectDraft, current: SimulationTaskEntity): boolean {
  const { operation_id, action_id, unit_id } = draft.correlation;
  return unit.operation_id === operation_id && unit.unit_id === unit_id && unit.next_progress.action_id === action_id
    && unit.plan_revision === current.value.plan_revision && unit.member_effects[0].source_id === draft.changes[2].entity_id;
}
function reserveMatches(draft: SimulationEffectDraft, current: SimulationTaskEntity): boolean {
  return current.value.inflight_unit === null
    && draft.changes[0].replacement.value.progress?.pending_unit_id === draft.correlation.unit_id;
}
function reservationMatches(reservation: SimulationEffectDraft, draft: SimulationEffectDraft, unit: DeviceUnit): boolean {
  return reservation.correlation.task_id === draft.correlation.task_id && reservation.correlation.unit_id === draft.correlation.unit_id
    && reservation.changes[1].entity_id === draft.changes[1].entity_id && reservation.changes[2].entity_id === draft.changes[2].entity_id
    && canonicalJson(reservation.changes[0].replacement.value.inflight_unit) === canonicalJson(unit);
}
function resultEvidenceMatches(draft: SimulationEffectDraft): boolean {
  const result = draft.payload.action_result;
  return result === null || (result.evidence_ids.length === draft.input_event_ids.length
    && !result.evidence_ids.some((id) => !draft.input_event_ids.includes(id)));
}
function correlationMatches(correlation: CorrelationData, identity: EffectIdentity, generation: string, pico_request_id: number): boolean {
  return correlation.operation_id === identity.operation_id && correlation.task_id === identity.task_id
    && correlation.action_id === identity.action_id && correlation.unit_id === identity.unit_id
    && correlation.communication_generation === generation && correlation.pico_request_id === pico_request_id;
}
function observationMatches(draft: ObservationDraft, identity: EffectIdentity, unit: DeviceUnit, device: SimulationDeviceEntity): boolean {
  const { correlation, payload } = draft;
  return payload.operation_id === identity.operation_id
    && correlationMatches(correlation, identity, payload.originating_communication_generation, payload.pico_request_id)
    && payload.observation.kind === ObservationKind.Terminal && payload.observation.result.operation === unit.command.operation
    && payload.originating_communication_generation === device.value.communication_generation
    && payload.observed_communication_generation === device.value.communication_generation;
}
function intentPayloadMatches(original: IntentDraft["payload"], observation: ObservationDraft["payload"], reservation: SimulationEffectDraft, unit: DeviceUnit): boolean {
  return original.operation_id === unit.operation_id && original.unit_id === unit.unit_id
    && original.communication_generation === observation.originating_communication_generation && original.pico_request_id === observation.pico_request_id
    && original.reservation_commit_ids.includes(reservation.commit_id)
    && canonicalJson(original.command) === canonicalJson(unit.command) && canonicalJson(original.member_effects) === canonicalJson(unit.member_effects);
}
function intentMatches(candidate: DurableFact, fact: DurableFact, observation: ObservationDraft, reservation: PublishedSettlement, identity: EffectIdentity, unit: DeviceUnit): boolean {
  if (candidate.draft.event_type !== JournalEventType.SendIntent) return false;
  const { payload, correlation } = candidate.draft;
  return candidate.receipt.record_seq > reservation.receipt.record_seq && candidate.receipt.record_seq < fact.receipt.record_seq
    && candidate.service_instance_id === observation.payload.originating_service_instance_id
    && correlationMatches(correlation, identity, payload.communication_generation, payload.pico_request_id)
    && intentPayloadMatches(payload, observation.payload, reservation.draft, unit);
}
function evidenceMatches(state: EffectState, draft: SimulationEffectDraft, unit: DeviceUnit, device: SimulationDeviceEntity, reservation: PublishedSettlement): boolean {
  if (!resultEvidenceMatches(draft)) return false;
  for (const event_id of draft.input_event_ids) {
    const fact = state.facts.get(event_id);
    if (!fact || fact.draft.event_type !== JournalEventType.DeviceObservation) return false;
    const observation = fact.draft;
    if (!observationMatches(observation, draft.correlation, unit, device)) return false;
    if (![...state.facts.values()].some((candidate) => intentMatches(candidate, fact, observation, reservation, draft.correlation, unit))) return false;
  }
  return true;
}
function settlementMatches(state: EffectState, draft: SimulationEffectDraft, unit: DeviceUnit): boolean {
  const reservation = state.settlements.get(singleMemberSettlementKey(draft.correlation.operation_id, EffectCommitPhase.Reserve));
  if (!reservation || "position_before" in reservation || "valve_before" in reservation || "pump_before" in reservation || "intake_before" in reservation || "parallel_before" in reservation || !reservationMatches(reservation.draft, draft, unit)) return false;
  const device = state.entities.get(`device/${draft.changes[1].entity_id}`);
  return device?.entity_kind === EntityKind.Device && evidenceMatches(state, draft, unit, device, reservation);
}
export function effectMatches(state: EffectState, draft: SimulationEffectDraft): boolean {
  const { operation_id, action_id } = draft.correlation;
  if (draft.settlement_keys[0] !== singleMemberSettlementKey(operation_id, draft.payload.phase)) return false;
  const current = state.entities.get(`task/${draft.changes[0].entity_id}`);
  if (current?.entity_kind !== EntityKind.Task || current.value.action_ids[current.value.action_index] !== action_id) return false;
  const unit = draft.payload.phase === EffectCommitPhase.Reserve ? draft.changes[0].replacement.value.inflight_unit : current.value.inflight_unit;
  if (!unit || unit.kind !== ExecutionUnitKind.Device || !deviceUnitMatches(unit, draft, current)) return false;
  return draft.payload.phase === EffectCommitPhase.Reserve ? reserveMatches(draft, current) : settlementMatches(state, draft, unit);
}
