import { TitrationSegmentError, TitrationSegmentErrorCode } from "../../application/tasks/titration/titration-segment-context.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { EffectCommitPhase } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity, SimulationTitrationSegmentDraft } from "../../../../contracts/src/simulation-commit.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import type { SavedTitrationSegment } from "../../../../contracts/src/titration-segment.js";
import type { SavedVisionWindow } from "../../../../contracts/src/vision-window-commit.js";
import { isTitrationSegmentEffect, isTitrationSegmentNotSent, isTitrationSegmentReserve, titrationSegmentEffectDraft } from "../../application/tasks/titration/titration-segment-effect-draft.js";
import { TitrationSegmentReservation } from "../../application/tasks/titration/titration-segment-transition.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { DurableFact, EffectBefore } from "./business-commit-state.js";
import { reservedEffectEvidence } from "./reserved-effect-facts.js";
import { titrationAbortEvidence } from "./titration-abort-facts.js";
import type { TitrationVisionState } from "./vision-ready-ledger.js";

type WindowReader = Pick<TitrationVisionState, "readLatestWindow">;
type State = Readonly<{ entities: ReadonlyMap<string, SimulationBusinessEntity>; facts: ReadonlyMap<string, DurableFact>; windows: WindowReader }>;
type StoredSegment = SavedTitrationSegment & Readonly<{ before: EffectBefore; window: SavedVisionWindow }>;
type PhaseContext = Readonly<{ ledger: TitrationSegmentLedger; state: State; draft: SimulationTitrationSegmentDraft }>;
function beforeFor(entities: State["entities"], draft: SimulationTitrationSegmentDraft): EffectBefore {
  const task = entities.get(`task/${draft.payload.request.task_id}`), device = entities.get(`device/${draft.payload.binding.device_id}`);
  if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device) throw new TitrationSegmentError(TitrationSegmentErrorCode.InvalidState);
  return { task, device };
}
function reservationFor(before: EffectBefore, window: SavedVisionWindow, draft: SimulationTitrationSegmentDraft) {
  return TitrationSegmentReservation.create({ ...before, window, request: draft.payload.request,
    execution_identity: { unit_id: draft.correlation.unit_id, operation_id: draft.correlation.operation_id }, now_ms: draft.payload.now_ms });
}
abstract class SegmentPhaseHandler { abstract matches(context: PhaseContext): boolean; }
class SegmentReserveHandler extends SegmentPhaseHandler {
  override matches(context: PhaseContext) { return context.ledger.matchesReserve(context.state, context.draft); }
}
class SegmentSettleHandler extends SegmentPhaseHandler {
  override matches(context: PhaseContext) { return context.ledger.matchesSettle(context.state, context.draft); }
}
const handlers: Readonly<Record<EffectCommitPhase, SegmentPhaseHandler>> = Object.freeze({
  [EffectCommitPhase.Reserve]: new SegmentReserveHandler(), [EffectCommitPhase.Settle]: new SegmentSettleHandler(),
});
export class TitrationSegmentLedger {
  private retiredRequests = new Set<string>();
  hasRequest(id: string) { return this.retiredRequests.has(id) || this.records.has(id); }
  private records = new Map<string, StoredSegment>();
  private operations = new Set<string>();
  private consumedWindows = new Set<string>();
  private keys = new Set<string>();
  private withdrawn = new Set<string>();
  has(key: string): boolean { return this.keys.has(key); }
  withdrawnOperation(operation_id: string): boolean { return this.withdrawn.has(operation_id); }
  read(request_id: string): SavedTitrationSegment | null {
    const value = this.records.get(request_id); return value ? structuredClone({ reserve: value.reserve, settle: value.settle }) : null;
  }
  matches(state: State, draft: SimulationTitrationSegmentDraft): boolean {
    try { return handlers[draft.payload.phase].matches({ ledger: this, state, draft }); } catch (error) {
      if (error instanceof TitrationSegmentError) return false;
      throw error;
    }
  }
  matchesReserve(state: State, draft: SimulationTitrationSegmentDraft): boolean {
    const window = state.windows.readLatestWindow(draft.payload.request.task_id);
    if (!window || window.commit.commit_id !== draft.payload.window_commit_id || !sameValue(window.commit.payload.binding, draft.payload.binding)
      || this.hasRequest(draft.payload.request.request_id) || this.operations.has(draft.correlation.operation_id) || this.consumedWindows.has(draft.payload.window_commit_id)) return false;
    if ([...state.entities.values()].some(entity => entity.entity_kind === EntityKind.Task && entity.value.inflight_unit !== null)) return false;
    const before = beforeFor(state.entities, draft), generation = before.device.value.communication_generation;
    if (generation === null) return false;
    const reservation = reservationFor(before, window, draft), expected = titrationSegmentEffectDraft(reservation.reservation, {
      commit_id: draft.commit_id, window_commit_id: window.commit.commit_id, binding: window.commit.payload.binding, request: draft.payload.request,
      execution_identity: { unit_id: reservation.unit.unit_id, operation_id: reservation.unit.operation_id }, communication_generation: generation, now_ms: draft.payload.now_ms });
    return sameValue(expected, draft);
  }
  matchesSettle(state: State, draft: SimulationTitrationSegmentDraft): boolean {
    const entry = this.records.get(draft.payload.request.request_id); if (!entry || entry.settle !== null) return false;
    const original = entry.reserve.commit, request = original.payload.request, reservation = reservationFor(entry.before, entry.window, original);
    if (isTitrationSegmentNotSent(draft)) return this.matchesNotSent(state, draft, entry, reservation);
    const facts = new Map([...state.facts].filter(([, value]) => value.draft.correlation.request_id === request.request_id
      && value.draft.correlation.vision_session_id === request.vision_session_id && value.draft.correlation.logical_operation_id === request.logical_operation_id));
    const evidence = reservedEffectEvidence(facts, original.correlation, draft.input_event_ids[0], { commit_id: original.commit_id,
      receipt: entry.reserve.receipt, snapshot: entry.before.task.value.snapshot, unit: reservation.unit, resources: reservation.resources });
    if (!evidence) return false;
    const current = { ...beforeFor(state.entities, original), now_ms: draft.payload.now_ms };
    const controlId = draft.input_event_ids[1];
    const control = controlId && titrationAbortEvidence(facts, original.correlation, controlId, evidence);
    if (controlId && !control) return false;
    const transition = control
      ? reservation.settleAbort(current, evidence.binding, { original: evidence.saved, control }, draft.commit_id)
      : reservation.settle(current, evidence.binding, evidence.saved, draft.commit_id);
    const expected = titrationSegmentEffectDraft(transition, { commit_id: draft.commit_id, window_commit_id: entry.window.commit.commit_id,
      binding: original.payload.binding, request, execution_identity: { unit_id: reservation.unit.unit_id, operation_id: reservation.unit.operation_id },
      communication_generation: evidence.binding.communication_generation, pico_request_id: evidence.binding.pico_request_id, now_ms: draft.payload.now_ms });
    return sameValue(expected, draft);
  }
  private matchesNotSent(state: State, draft: SimulationTitrationSegmentDraft, entry: StoredSegment, reservation: TitrationSegmentReservation): boolean {
    const { commit: original, receipt } = entry.reserve;
    if ([...state.facts.values()].some(fact => fact.draft.payload.operation_id === original.correlation.operation_id)) return false;
    const current = { ...beforeFor(state.entities, original), now_ms: draft.payload.now_ms };
    const transition = reservation.settleNotSent(current, receipt.event_id, draft.commit_id);
    const expected = titrationSegmentEffectDraft(transition, { ...original.payload, commit_id: draft.commit_id, now_ms: current.now_ms,
      execution_identity: { unit_id: reservation.unit.unit_id, operation_id: reservation.unit.operation_id },
      communication_generation: original.correlation.communication_generation });
    return sameValue(expected, draft);
  }
  remember(entities: State["entities"], windows: WindowReader, draft: SimulationBusinessDraft, receipt: DurableReceipt): void {
    if (!isTitrationSegmentEffect(draft)) return;
    const request_id = draft.payload.request.request_id;
    if (isTitrationSegmentReserve(draft)) {
      const window = windows.readLatestWindow(draft.payload.request.task_id); if (!window) throw new Error("Validated finite segment window is unavailable.");
      this.records.set(request_id, immutableCopy({ reserve: { commit: draft, receipt }, settle: null, before: beforeFor(entities, draft), window }));
      this.operations.add(draft.correlation.operation_id); this.consumedWindows.add(window.commit.commit_id);
    } else {
      const entry = this.records.get(request_id); if (!entry) throw new Error("Validated finite segment reservation is unavailable.");
      this.records.set(request_id, immutableCopy({ ...entry, settle: { commit: draft, receipt } }));
      if (isTitrationSegmentNotSent(draft)) this.withdrawn.add(draft.correlation.operation_id);
    }
    for (const key of draft.settlement_keys) this.keys.add(key);
  }
  checkpoint(expired: ReadonlySet<string>) {
    return {
      retiredRequests: [...this.retiredRequests, ...[...this.records].filter(([, entry]) => expired.has(entry.before.task.entity_id)).map(([id]) => id)],
      records: [...this.records].filter(([, entry]) => !expired.has(entry.before.task.entity_id)),
      operations: [...this.operations],
      consumedWindows: [...this.consumedWindows],
      keys: [...this.keys],
      withdrawn: [...this.withdrawn],
    };
  }
  restore(saved: ReturnType<TitrationSegmentLedger["checkpoint"]>): void {
    this.retiredRequests = new Set(saved.retiredRequests);
    this.records = new Map(saved.records);
    this.operations = new Set(saved.operations);
    this.consumedWindows = new Set(saved.consumedWindows);
    this.keys = new Set(saved.keys);
    this.withdrawn = new Set(saved.withdrawn);
  }
  fork(): TitrationSegmentLedger {
    const copy = new TitrationSegmentLedger(); copy.retiredRequests = new Set(this.retiredRequests); copy.records = new Map(this.records);
    copy.operations = new Set(this.operations); copy.consumedWindows = new Set(this.consumedWindows); copy.keys = new Set(this.keys);
    copy.withdrawn = new Set(this.withdrawn); return copy;
  }
}
