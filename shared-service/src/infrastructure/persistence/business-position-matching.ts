import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase, SimulationEffectOperation, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity, SimulationPositionEffectDraft } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { createPositionReservation } from "../../application/tasks/primitives/position-reservation.js";
import type { PositionReservation } from "../../application/tasks/primitives/position-reservation.js";
import type { PositionDispatchBinding, SavedPositionObservation, PositionTransition } from "../../application/tasks/primitives/position-transition-support.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact, EffectBefore, PublishedEffectSettlement, PublishedPositionSettlement } from "./business-commit-state.js";
import { sameMemberOwner, reservedEffectEvidence } from "./reserved-effect-facts.js";

type PositionState = Readonly<{
  entities: ReadonlyMap<string, SimulationBusinessEntity>;
  settlements: ReadonlyMap<string, PublishedEffectSettlement>;
  facts: ReadonlyMap<string, DurableFact>;
}>;
type PublishedReservation = PublishedPositionSettlement & Readonly<{ position_before: EffectBefore }>;
export function isPositionEffect(draft: SimulationBusinessDraft): draft is SimulationPositionEffectDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.Position;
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
  matches(transition: PositionTransition): boolean {
    return transition.phase === this.draft.payload.phase && sameValue(transition.changes, this.draft.changes)
      && sameValue(transition.input_event_ids, this.draft.input_event_ids) && sameValue(transition.settlement_keys, this.draft.settlement_keys);
  }
  original(): PublishedReservation | undefined {
    const entry = this.state.settlements.get(singleMemberSettlementKey(this.draft.correlation.operation_id, EffectCommitPhase.Reserve));
    if (!entry || !("position_before" in entry) || !entry.position_before || entry.draft.payload.phase !== EffectCommitPhase.Reserve) return undefined;
    if (!sameMemberOwner(entry.draft.correlation, this.draft.correlation) || entry.draft.changes[1].entity_id !== this.device.entity_id) return undefined;
    return { ...entry, position_before: entry.position_before };
  }
  evidence(reservation: PublishedReservation, original: PositionReservation): Readonly<{ saved: SavedPositionObservation; binding: PositionDispatchBinding }> | undefined {
    return reservedEffectEvidence(this.state.facts, this.draft.correlation, this.draft.input_event_ids[0], {
      commit_id: reservation.draft.commit_id, receipt: reservation.receipt, snapshot: reservation.position_before.task.value.snapshot,
      unit: original.unit, resources: original.resources,
    });
  }
}
abstract class PositionPhaseHandler { abstract matches(context: PositionEffectContext): boolean; }
class PositionReserveHandler extends PositionPhaseHandler {
  override matches(context: PositionEffectContext): boolean {
    if ([...context.state.entities.values()].some(entity => entity.entity_kind === EntityKind.Task && entity.value.inflight_unit !== null)) return false;
    const unit = context.draft.changes[0].replacement.value.inflight_unit; if (unit === null) return false;
    const identity = context.draft.correlation, original = createPositionReservation({ task: context.task, device: context.device,
      now_ms: context.draft.payload.now_ms, parent_node_id: unit.node_id,
      execution_identity: { unit_id: identity.unit_id, operation_id: identity.operation_id } });
    if (identity.communication_generation !== undefined && identity.communication_generation !== context.device.value.communication_generation) return false;
    return context.matches(original.reservation);
  }
}
class PositionSettleHandler extends PositionPhaseHandler {
  override matches(context: PositionEffectContext): boolean {
    const reservation = context.original(); if (!reservation) return false;
    const unit = reservation.draft.changes[0].replacement.value.inflight_unit; if (unit === null) return false;
    const identity = reservation.draft.correlation, original = createPositionReservation({ ...reservation.position_before,
      now_ms: reservation.draft.payload.now_ms, parent_node_id: unit.node_id,
      execution_identity: { unit_id: identity.unit_id, operation_id: identity.operation_id } });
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
