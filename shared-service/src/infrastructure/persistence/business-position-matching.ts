import { createHash } from "node:crypto";
import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { CorrelationData } from "../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase, SimulationEffectOperation, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessCommit, SimulationBusinessEntity, SimulationPositionEffectDraft } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { WaterPositionReservation } from "../../application/tasks/water-position-transition.js";
import type { PositionDispatchBinding, SavedPositionObservation, WaterPositionTransition } from "../../application/tasks/water-position-transition.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact, PositionBefore, PublishedEffectSettlement, PublishedPositionSettlement } from "./business-commit-state.js";
import { canonicalJson } from "./canonical-json.js";

type PositionState = Readonly<{
  entities: ReadonlyMap<string, SimulationBusinessEntity>;
  settlements: ReadonlyMap<string, PublishedEffectSettlement>;
  facts: ReadonlyMap<string, DurableFact>;
}>;
type Identity = SimulationPositionEffectDraft["correlation"];
type Observation = Extract<DurableFact["draft"], { event_type: JournalEventType.DeviceObservation }>;
type PublishedReservation = PublishedPositionSettlement & Readonly<{ position_before: PositionBefore }>;
const hash = (value: object): string => createHash("sha256").update(canonicalJson(value)).digest("hex");
export function isPositionEffect(draft: SimulationBusinessCommit): draft is SimulationPositionEffectDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.Position;
}
function sameOwner(correlation: CorrelationData, identity: Identity): boolean {
  return correlation.task_id === identity.task_id && correlation.action_id === identity.action_id
    && correlation.unit_id === identity.unit_id && correlation.operation_id === identity.operation_id;
}
function bound(fact: DurableFact, identity: Identity, observation: Observation["payload"]): boolean {
  const correlation = fact.draft.correlation;
  return sameOwner(correlation, identity) && fact.service_instance_id === observation.originating_service_instance_id
    && correlation.communication_generation === observation.originating_communication_generation && correlation.pico_request_id === observation.pico_request_id;
}
function registered(facts: ReadonlyMap<string, DurableFact>, intent: DurableFact, observed: DurableFact,
  identity: Identity, observation: Observation["payload"]): boolean {
  return [...facts.values()].some(candidate => {
    if (candidate.draft.event_type !== JournalEventType.ProtocolRegistered || !bound(candidate, identity, observation)) return false;
    const payload = candidate.draft.payload;
    return candidate.receipt.record_seq > intent.receipt.record_seq && candidate.receipt.record_seq < observed.receipt.record_seq
      && payload.operation_id === identity.operation_id && payload.originating_service_instance_id === observation.originating_service_instance_id
      && payload.originating_communication_generation === observation.originating_communication_generation
      && payload.observed_communication_generation === observation.originating_communication_generation && payload.pico_request_id === observation.pico_request_id;
  });
}
function intentMatches(candidate: DurableFact, observed: DurableFact, reservation: PublishedReservation, original: WaterPositionReservation, identity: Identity, observation: Observation["payload"]): boolean {
  if (candidate.draft.event_type !== JournalEventType.SendIntent || !bound(candidate, identity, observation)) return false;
  const payload = candidate.draft.payload, snapshot = reservation.position_before.task.value.snapshot;
  return candidate.receipt.record_seq > reservation.receipt.record_seq && candidate.receipt.record_seq < observed.receipt.record_seq
    && payload.operation_id === identity.operation_id && payload.unit_id === identity.unit_id
    && payload.communication_generation === observation.originating_communication_generation && payload.pico_request_id === observation.pico_request_id
    && payload.reservation_commit_ids.includes(reservation.draft.commit_id) && payload.target_operation_id === null
    && sameValue(payload.command, original.unit.command) && sameValue(payload.member_effects, original.unit.member_effects)
    && sameValue(payload.resources, original.resources) && sameValue(payload.snapshot_refs, {
      config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations),
    });
}
class PositionEffectContext {
  private constructor(readonly state: PositionState, readonly draft: SimulationPositionEffectDraft,
    readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity) { Object.freeze(this); }
  static create(state: PositionState, draft: SimulationPositionEffectDraft): PositionEffectContext | undefined {
    const task = state.entities.get(`task/${draft.changes[0].entity_id}`), device = state.entities.get(`device/${draft.changes[1].entity_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device) return undefined;
    if (task.entity_id !== draft.correlation.task_id || task.value.action_ids[task.value.action_index] !== draft.correlation.action_id) return undefined;
    return new PositionEffectContext(state, draft, task, device);
  }
  matches(transition: WaterPositionTransition): boolean {
    return transition.phase === this.draft.payload.phase && sameValue(transition.changes, this.draft.changes)
      && sameValue(transition.input_event_ids, this.draft.input_event_ids) && sameValue(transition.settlement_keys, this.draft.settlement_keys);
  }
  original(): PublishedReservation | undefined {
    const entry = this.state.settlements.get(singleMemberSettlementKey(this.draft.correlation.operation_id, EffectCommitPhase.Reserve));
    if (!entry || !("position_before" in entry) || !entry.position_before || entry.draft.payload.phase !== EffectCommitPhase.Reserve) return undefined;
    if (!sameOwner(entry.draft.correlation, this.draft.correlation) || entry.draft.changes[1].entity_id !== this.device.entity_id) return undefined;
    return { ...entry, position_before: entry.position_before };
  }
  evidence(reservation: PublishedReservation, original: WaterPositionReservation): Readonly<{ saved: SavedPositionObservation; binding: PositionDispatchBinding }> | undefined {
    const event_id = this.draft.input_event_ids[0], identity = this.draft.correlation;
    const observed = event_id ? this.state.facts.get(event_id) : undefined;
    if (!observed || observed.draft.event_type !== JournalEventType.DeviceObservation) return undefined;
    const observation = observed.draft.payload;
    if (!bound(observed, identity, observation) || observation.operation_id !== identity.operation_id) return undefined;
    if (identity.communication_generation !== undefined && identity.communication_generation !== observation.originating_communication_generation) return undefined;
    if (identity.pico_request_id !== undefined && identity.pico_request_id !== observation.pico_request_id) return undefined;
    const linked = [...this.state.facts.values()].some(intent => intentMatches(intent, observed, reservation, original, identity, observation)
      && registered(this.state.facts, intent, observed, identity, observation));
    if (!linked) return undefined;
    return { saved: { fact: { ...observation, event_id: observed.receipt.event_id }, receipt: observed.receipt },
      binding: { operation_id: identity.operation_id, unit_id: identity.unit_id, service_instance_id: observation.originating_service_instance_id,
        communication_generation: observation.originating_communication_generation, pico_request_id: observation.pico_request_id } };
  }
}
abstract class PositionPhaseHandler { abstract matches(context: PositionEffectContext): boolean; }
class PositionReserveHandler extends PositionPhaseHandler {
  override matches(context: PositionEffectContext): boolean {
    if ([...context.state.entities.values()].some(entity => entity.entity_kind === EntityKind.Task && entity.value.inflight_unit !== null)) return false;
    const identity = context.draft.correlation, original = WaterPositionReservation.create({ task: context.task, device: context.device,
      now_ms: context.draft.payload.now_ms, execution_identity: { unit_id: identity.unit_id, operation_id: identity.operation_id } });
    if (identity.communication_generation !== undefined && identity.communication_generation !== context.device.value.communication_generation) return false;
    return context.matches(original.reservation);
  }
}
class PositionSettleHandler extends PositionPhaseHandler {
  override matches(context: PositionEffectContext): boolean {
    const reservation = context.original(); if (!reservation) return false;
    const identity = reservation.draft.correlation, original = WaterPositionReservation.create({ ...reservation.position_before,
      now_ms: reservation.draft.payload.now_ms, execution_identity: { unit_id: identity.unit_id, operation_id: identity.operation_id } });
    const evidence = context.evidence(reservation, original); if (!evidence) return false;
    return context.matches(original.settle({ task: context.task, device: context.device, now_ms: context.draft.payload.now_ms },
      evidence.binding, evidence.saved, context.draft.commit_id));
  }
}
const handlers: Readonly<Record<EffectCommitPhase, PositionPhaseHandler>> = Object.freeze({
  [EffectCommitPhase.Reserve]: new PositionReserveHandler(), [EffectCommitPhase.Settle]: new PositionSettleHandler(),
});
export function positionEffectMatches(state: PositionState, draft: SimulationPositionEffectDraft): boolean {
  try { const context = PositionEffectContext.create(state, draft); return context !== undefined && handlers[draft.payload.phase].matches(context); }
  catch { return false; }
}
