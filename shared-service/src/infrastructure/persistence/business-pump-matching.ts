import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase, SimulationEffectOperation, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessCommit, SimulationBusinessEntity, SimulationPumpEffectDraft } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { WaterPumpReservation } from "../../application/tasks/water-pump-transition.js";
import type { WaterPumpTransition } from "../../application/tasks/water-pump-transition.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact, EffectBefore, PublishedEffectSettlement, PublishedPumpSettlement } from "./business-commit-state.js";
import { sameMemberOwner, singleMemberEffectEvidence } from "./single-member-effect-facts.js";

type PumpState = Readonly<{ entities: ReadonlyMap<string, SimulationBusinessEntity>;
  settlements: ReadonlyMap<string, PublishedEffectSettlement>; facts: ReadonlyMap<string, DurableFact> }>;
type PublishedReservation = PublishedPumpSettlement & Readonly<{ pump_before: EffectBefore }>;
export function isPumpEffect(draft: SimulationBusinessCommit): draft is SimulationPumpEffectDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.Pump;
}
class PumpEffectContext {
  private constructor(readonly state: PumpState, readonly draft: SimulationPumpEffectDraft,
    readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity) { Object.freeze(this); }
  static create(state: PumpState, draft: SimulationPumpEffectDraft): PumpEffectContext | undefined {
    const task = state.entities.get(`task/${draft.changes[0].entity_id}`), device = state.entities.get(`device/${draft.changes[1].entity_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device) return undefined;
    if (task.entity_id !== draft.correlation.task_id || task.value.action_ids[task.value.action_index] !== draft.correlation.action_id) return undefined;
    return new PumpEffectContext(state, draft, task, device);
  }
  matches(transition: WaterPumpTransition): boolean {
    return transition.phase === this.draft.payload.phase && sameValue(transition.changes, this.draft.changes)
      && sameValue(transition.input_event_ids, this.draft.input_event_ids) && sameValue(transition.settlement_keys, this.draft.settlement_keys);
  }
  original(): PublishedReservation | undefined {
    const entry = this.state.settlements.get(singleMemberSettlementKey(this.draft.correlation.operation_id, EffectCommitPhase.Reserve));
    if (!entry || !("pump_before" in entry) || !entry.pump_before || entry.draft.payload.phase !== EffectCommitPhase.Reserve) return undefined;
    if (!sameMemberOwner(entry.draft.correlation, this.draft.correlation) || entry.draft.changes[1].entity_id !== this.device.entity_id) return undefined;
    return { ...entry, pump_before: entry.pump_before };
  }
}
abstract class PumpPhaseHandler { abstract matches(context: PumpEffectContext): boolean; }
class PumpReserveHandler extends PumpPhaseHandler {
  override matches(context: PumpEffectContext): boolean {
    if ([...context.state.entities.values()].some(entity => entity.entity_kind === EntityKind.Task && entity.value.inflight_unit !== null)) return false;
    const identity = context.draft.correlation;
    if (identity.communication_generation !== undefined && identity.communication_generation !== context.device.value.communication_generation) return false;
    const original = WaterPumpReservation.create({ task: context.task, device: context.device,
      now_ms: context.draft.payload.now_ms, execution_identity: { unit_id: identity.unit_id, operation_id: identity.operation_id } });
    return context.matches(original.reservation);
  }
}
class PumpSettleHandler extends PumpPhaseHandler {
  override matches(context: PumpEffectContext): boolean {
    const reservation = context.original(); if (!reservation) return false;
    const identity = reservation.draft.correlation, original = WaterPumpReservation.create({ ...reservation.pump_before,
      now_ms: reservation.draft.payload.now_ms, execution_identity: { unit_id: identity.unit_id, operation_id: identity.operation_id } });
    const evidence = singleMemberEffectEvidence(context.state.facts, context.draft.correlation, context.draft.input_event_ids[0], {
      commit_id: reservation.draft.commit_id, receipt: reservation.receipt, snapshot: reservation.pump_before.task.value.snapshot,
      unit: original.unit, resources: original.resources,
    });
    if (!evidence) return false;
    if (identity.communication_generation !== undefined && identity.communication_generation !== evidence.binding.communication_generation) return false;
    if (identity.pico_request_id !== undefined && identity.pico_request_id !== evidence.binding.pico_request_id) return false;
    return context.matches(original.settle({ task: context.task, device: context.device, now_ms: context.draft.payload.now_ms },
      evidence.binding, evidence.saved, context.draft.commit_id));
  }
}
const handlers: Readonly<Record<EffectCommitPhase, PumpPhaseHandler>> = Object.freeze({
  [EffectCommitPhase.Reserve]: new PumpReserveHandler(), [EffectCommitPhase.Settle]: new PumpSettleHandler(),
});
export function pumpEffectMatches(state: PumpState, draft: SimulationPumpEffectDraft): boolean {
  try { const context = PumpEffectContext.create(state, draft); return context !== undefined && handlers[draft.payload.phase].matches(context); }
  catch { return false; }
}
