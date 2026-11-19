import { createHash } from "node:crypto";
import type { ExecutionUnit } from "../../../../contracts/src/execution-unit.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { CorrelationData } from "../../../../contracts/src/journal-schema.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";
import { canonicalJson } from "./canonical-json.js";

type Identity = Readonly<Required<Pick<CorrelationData, "task_id" | "action_id" | "unit_id" | "operation_id">>
  & Pick<CorrelationData, "communication_generation" | "pico_request_id">>;
type Observation = Extract<DurableFact["draft"], { event_type: JournalEventType.DeviceObservation }>;
type Intent = Extract<DurableFact["draft"], { event_type: JournalEventType.SendIntent }>;
export type EffectReservation = Readonly<{ commit_id: string; receipt: DurableReceipt; snapshot: SimulationSnapshot;
  unit: ExecutionUnit; resources: Intent["payload"]["resources"] }>;
const hash = (value: object): string => createHash("sha256").update(canonicalJson(value)).digest("hex");
export function sameMemberOwner(correlation: CorrelationData, identity: Identity): boolean {
  return correlation.task_id === identity.task_id && correlation.action_id === identity.action_id
    && correlation.unit_id === identity.unit_id && correlation.operation_id === identity.operation_id;
}
function bound(fact: DurableFact, identity: Identity, observation: Observation["payload"]): boolean {
  const correlation = fact.draft.correlation;
  return sameMemberOwner(correlation, identity) && fact.service_instance_id === observation.originating_service_instance_id
    && correlation.communication_generation === observation.originating_communication_generation && correlation.pico_request_id === observation.pico_request_id;
}
function registration(facts: ReadonlyMap<string, DurableFact>, intent: DurableFact, observed: DurableFact, identity: Identity, observation: Observation["payload"]): DurableFact | undefined {
  return [...facts.values()].find(candidate => {
    if (candidate.draft.event_type !== JournalEventType.ProtocolRegistered || !bound(candidate, identity, observation)) return false;
    const payload = candidate.draft.payload;
    return candidate.receipt.record_seq > intent.receipt.record_seq && candidate.receipt.record_seq < observed.receipt.record_seq
      && payload.operation_id === identity.operation_id && payload.originating_service_instance_id === observation.originating_service_instance_id
      && payload.originating_communication_generation === observation.originating_communication_generation
      && payload.observed_communication_generation === observation.originating_communication_generation && payload.pico_request_id === observation.pico_request_id;
  });
}
function intentMatches(candidate: DurableFact, observed: DurableFact, reservation: EffectReservation, identity: Identity, observation: Observation["payload"]): candidate is DurableFact & { draft: Intent } {
  if (candidate.draft.event_type !== JournalEventType.SendIntent || !bound(candidate, identity, observation)) return false;
  const payload = candidate.draft.payload, snapshot = reservation.snapshot;
  return candidate.receipt.record_seq > reservation.receipt.record_seq && candidate.receipt.record_seq < observed.receipt.record_seq
    && payload.operation_id === identity.operation_id && payload.unit_id === identity.unit_id
    && payload.communication_generation === observation.originating_communication_generation && payload.pico_request_id === observation.pico_request_id
    && payload.reservation_commit_ids.includes(reservation.commit_id) && payload.target_operation_id === null
    && sameValue(payload.command, reservation.unit.command) && sameValue(payload.member_effects, reservation.unit.member_effects)
    && sameValue(payload.resources, reservation.resources) && sameValue(payload.snapshot_refs, {
      config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations),
    });
}
export function reservedEffectEvidence(facts: ReadonlyMap<string, DurableFact>, identity: Identity, event_id: string | undefined, reservation: EffectReservation) {
  const observed = event_id ? facts.get(event_id) : undefined;
  if (!observed || observed.draft.event_type !== JournalEventType.DeviceObservation) return undefined;
  const observation = observed.draft.payload;
  if (!bound(observed, identity, observation) || observation.operation_id !== identity.operation_id) return undefined;
  if (identity.communication_generation !== undefined && identity.communication_generation !== observation.originating_communication_generation) return undefined;
  if (identity.pico_request_id !== undefined && identity.pico_request_id !== observation.pico_request_id) return undefined;
  for (const intent of facts.values()) {
    if (!intentMatches(intent, observed, reservation, identity, observation)) continue;
    const registered = registration(facts, intent, observed, identity, observation);
    if (!registered) continue;
    return { saved: { fact: { ...observation, event_id: observed.receipt.event_id }, receipt: observed.receipt },
      binding: { operation_id: identity.operation_id, unit_id: identity.unit_id, service_instance_id: observation.originating_service_instance_id,
        communication_generation: observation.originating_communication_generation, pico_request_id: observation.pico_request_id },
      registered: registered.receipt, snapshot_refs: intent.draft.payload.snapshot_refs };
  }
  return undefined;
}
