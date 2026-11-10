import { EntityKind } from "../../../../contracts/src/common.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase, SimulationEffectOperation, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessCommit, SimulationBusinessEntity, SimulationIntakePumpDraft } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { WaterIntakePumpReservation } from "../../application/tasks/water-intake-pump-transition.js";
import type { WaterIntakePumpTransition } from "../../application/tasks/water-intake-pump-transition.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact, IntakePumpBefore, PublishedEffectSettlement, PublishedIntakePumpSettlement } from "./business-commit-state.js";
import { sameMemberOwner, singleMemberEffectEvidence } from "./single-member-effect-facts.js";

type IntakeState = Readonly<{ entities: ReadonlyMap<string, SimulationBusinessEntity>;
  settlements: ReadonlyMap<string, PublishedEffectSettlement>; facts: ReadonlyMap<string, DurableFact> }>;
type PublishedReservation = PublishedIntakePumpSettlement & Readonly<{ intake_before: IntakePumpBefore }>;
export function isIntakePumpEffect(draft: SimulationBusinessCommit): draft is SimulationIntakePumpDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.IntakePump;
}
class IntakeEffectContext {
  private constructor(readonly state: IntakeState, readonly draft: SimulationIntakePumpDraft,
    readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity, readonly inventory: SimulationInventoryEntity) { Object.freeze(this); }
  static create(state: IntakeState, draft: SimulationIntakePumpDraft): IntakeEffectContext | undefined {
    const task = state.entities.get(`task/${draft.changes[0].entity_id}`), device = state.entities.get(`device/${draft.changes[1].entity_id}`), inventory = state.entities.get(`inventory/${draft.changes[2].entity_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || inventory?.entity_kind !== EntityKind.Inventory) return undefined;
    if (task.entity_id !== draft.correlation.task_id || task.value.action_ids[task.value.action_index] !== draft.correlation.action_id) return undefined;
    return new IntakeEffectContext(state, draft, task, device, inventory);
  }
  matches(transition: WaterIntakePumpTransition): boolean {
    return transition.phase === this.draft.payload.phase && sameValue(transition.changes, this.draft.changes)
      && sameValue(transition.input_event_ids, this.draft.input_event_ids) && sameValue(transition.settlement_keys, this.draft.settlement_keys);
  }
  original(): PublishedReservation | undefined {
    const entry = this.state.settlements.get(singleMemberSettlementKey(this.draft.correlation.operation_id, EffectCommitPhase.Reserve));
    if (!entry || !("intake_before" in entry) || !entry.intake_before || entry.draft.payload.phase !== EffectCommitPhase.Reserve) return undefined;
    if (!sameMemberOwner(entry.draft.correlation, this.draft.correlation) || entry.draft.changes[1].entity_id !== this.device.entity_id
      || entry.draft.changes[2].entity_id !== this.inventory.entity_id) return undefined;
    return { ...entry, intake_before: entry.intake_before };
  }
}
abstract class IntakePhaseHandler { abstract matches(context: IntakeEffectContext): boolean; }
class IntakeReserveHandler extends IntakePhaseHandler {
  override matches(context: IntakeEffectContext): boolean {
    if ([...context.state.entities.values()].some(entity => entity.entity_kind === EntityKind.Task && entity.value.inflight_unit !== null)) return false;
    const identity = context.draft.correlation;
    if (identity.communication_generation !== undefined && identity.communication_generation !== context.device.value.communication_generation) return false;
    const inventories = [...context.state.entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
    const original = WaterIntakePumpReservation.create({ task: context.task, device: context.device, inventories,
      now_ms: context.draft.payload.now_ms, execution_identity: { unit_id: identity.unit_id, operation_id: identity.operation_id } });
    return context.matches(original.reservation);
  }
}
class IntakeSettleHandler extends IntakePhaseHandler {
  override matches(context: IntakeEffectContext): boolean {
    const reservation = context.original(); if (!reservation) return false;
    const identity = reservation.draft.correlation, original = WaterIntakePumpReservation.create({ ...reservation.intake_before,
      inventories: [reservation.intake_before.inventory], now_ms: reservation.draft.payload.now_ms,
      execution_identity: { unit_id: identity.unit_id, operation_id: identity.operation_id } });
    const evidence = singleMemberEffectEvidence(context.state.facts, context.draft.correlation, context.draft.input_event_ids[0], {
      commit_id: reservation.draft.commit_id, receipt: reservation.receipt, snapshot: reservation.intake_before.task.value.snapshot,
      unit: original.unit, resources: original.resources,
    });
    if (!evidence) return false;
    if (identity.communication_generation !== undefined && identity.communication_generation !== evidence.binding.communication_generation) return false;
    if (identity.pico_request_id !== undefined && identity.pico_request_id !== evidence.binding.pico_request_id) return false;
    return context.matches(original.settle({ task: context.task, device: context.device, inventory: context.inventory, now_ms: context.draft.payload.now_ms },
      evidence.binding, evidence.saved, context.draft.commit_id));
  }
}
const handlers: Readonly<Record<EffectCommitPhase, IntakePhaseHandler>> = Object.freeze({
  [EffectCommitPhase.Reserve]: new IntakeReserveHandler(), [EffectCommitPhase.Settle]: new IntakeSettleHandler(),
});
export function intakePumpEffectMatches(state: IntakeState, draft: SimulationIntakePumpDraft): boolean {
  try { const context = IntakeEffectContext.create(state, draft); return context !== undefined && handlers[draft.payload.phase].matches(context); }
  catch { return false; }
}
