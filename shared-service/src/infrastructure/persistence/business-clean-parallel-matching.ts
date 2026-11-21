import { EntityKind } from "../../../../contracts/src/common.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase, SimulationEffectOperation, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity, SimulationCleanParallelDraft } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { CleanParallelReservationLike } from "../../application/tasks/cleaning/clean-parallel-reservation.js";
import { createCleanParallelReservation } from "../../application/tasks/cleaning/clean-parallel-reservation.js";
import type { CleanParallelTransition } from "../../application/tasks/cleaning/clean-parallel-support.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact, CleanParallelBefore, PublishedEffectSettlement, PublishedCleanParallelSettlement } from "./business-commit-state.js";
import { sameMemberOwner, reservedEffectEvidence } from "./reserved-effect-facts.js";

type ParallelState = Readonly<{ entities: ReadonlyMap<string, SimulationBusinessEntity>;
  settlements: ReadonlyMap<string, PublishedEffectSettlement>; facts: ReadonlyMap<string, DurableFact> }>;
type PublishedReservation = PublishedCleanParallelSettlement & Readonly<{ parallel_before: CleanParallelBefore }>;
export function isCleanParallelEffect(draft: SimulationBusinessDraft): draft is SimulationCleanParallelDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.CleanParallelPump;
}
class ParallelEffectContext {
  private constructor(readonly state: ParallelState, readonly draft: SimulationCleanParallelDraft,
    readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity, readonly inventory: SimulationInventoryEntity) { Object.freeze(this); }
  static create(state: ParallelState, draft: SimulationCleanParallelDraft): ParallelEffectContext | undefined {
    const task = state.entities.get(`task/${draft.changes[0].entity_id}`), device = state.entities.get(`device/${draft.changes[1].entity_id}`), inventory = state.entities.get(`inventory/${draft.changes[2].entity_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || inventory?.entity_kind !== EntityKind.Inventory) return undefined;
    if (task.entity_id !== draft.correlation.task_id || task.value.action_ids[task.value.action_index] !== draft.correlation.action_id) return undefined;
    return new ParallelEffectContext(state, draft, task, device, inventory);
  }
  matches(transition: CleanParallelTransition): boolean {
    return transition.phase === this.draft.payload.phase && sameValue(transition.changes, this.draft.changes)
      && sameValue(transition.input_event_ids, this.draft.input_event_ids) && sameValue(transition.settlement_keys, this.draft.settlement_keys);
  }
  original(): PublishedReservation | undefined {
    const entry = this.state.settlements.get(singleMemberSettlementKey(this.draft.correlation.operation_id, EffectCommitPhase.Reserve));
    if (!entry || !("parallel_before" in entry) || !entry.parallel_before || entry.draft.payload.phase !== EffectCommitPhase.Reserve) return undefined;
    const sibling = this.state.settlements.get(entry.draft.settlement_keys[1]);
    if (!sibling || sibling.draft.commit_id !== entry.draft.commit_id || sibling.receipt.event_id !== entry.receipt.event_id) return undefined;
    if (!sameMemberOwner(entry.draft.correlation, this.draft.correlation) || entry.draft.changes[1].entity_id !== this.device.entity_id
      || entry.draft.changes[2].entity_id !== this.inventory.entity_id) return undefined;
    return { ...entry, parallel_before: entry.parallel_before };
  }
  evidence(reservation: PublishedReservation, original: CleanParallelReservationLike) {
    const request = { commit_id: reservation.draft.commit_id, receipt: reservation.receipt, snapshot: reservation.parallel_before.task.value.snapshot,
      unit: original.unit, resources: original.resources }, identity = this.draft.correlation;
    const first = reservedEffectEvidence(this.state.facts, identity, this.draft.input_event_ids[0], request);
    const second = reservedEffectEvidence(this.state.facts, identity, this.draft.input_event_ids[1], request);
    const group = reservedEffectEvidence(this.state.facts, identity, this.draft.input_event_ids[2], request);
    if (!first || !second || !group || !sameValue(first.binding, group.binding) || !sameValue(second.binding, group.binding)) return undefined;
    return { binding: group.binding, saved: { members: [first.saved, second.saved] as const, group: group.saved } };
  }
}
abstract class ParallelPhaseHandler { abstract matches(context: ParallelEffectContext): boolean; }
class ParallelReserveHandler extends ParallelPhaseHandler {
  override matches(context: ParallelEffectContext): boolean {
    if ([...context.state.entities.values()].some(entity => entity.entity_kind === EntityKind.Task && entity.value.inflight_unit !== null)) return false;
    const identity = context.draft.correlation;
    if (identity.communication_generation !== undefined && identity.communication_generation !== context.device.value.communication_generation) return false;
    const inventories = [...context.state.entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
    const original = createCleanParallelReservation({ task: context.task, device: context.device, inventories,
      now_ms: context.draft.payload.now_ms, execution_identity: { unit_id: identity.unit_id, operation_id: identity.operation_id } });
    return context.matches(original.reservation);
  }
}
class ParallelSettleHandler extends ParallelPhaseHandler {
  override matches(context: ParallelEffectContext): boolean {
    const reservation = context.original(); if (!reservation) return false;
    const identity = reservation.draft.correlation, original = createCleanParallelReservation({ ...reservation.parallel_before,
      now_ms: reservation.draft.payload.now_ms, execution_identity: { unit_id: identity.unit_id, operation_id: identity.operation_id } });
    const evidence = context.evidence(reservation, original); if (!evidence) return false;
    if (identity.communication_generation !== undefined && identity.communication_generation !== evidence.binding.communication_generation) return false;
    if (identity.pico_request_id !== undefined && identity.pico_request_id !== evidence.binding.pico_request_id) return false;
    return context.matches(original.settle({ task: context.task, device: context.device, inventory: context.inventory, now_ms: context.draft.payload.now_ms },
      evidence.binding, evidence.saved, context.draft.commit_id));
  }
}
const handlers: Readonly<Record<EffectCommitPhase, ParallelPhaseHandler>> = Object.freeze({
  [EffectCommitPhase.Reserve]: new ParallelReserveHandler(), [EffectCommitPhase.Settle]: new ParallelSettleHandler(),
});
export function cleanParallelEffectMatches(state: ParallelState, draft: SimulationCleanParallelDraft): boolean {
  try { const context = ParallelEffectContext.create(state, draft); return context !== undefined && handlers[draft.payload.phase].matches(context); }
  catch { return false; }
}
