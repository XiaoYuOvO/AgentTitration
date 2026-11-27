import { PauseReason, TaskStatus, TaskRequirementKind, type TaskPause } from "../../../../contracts/src/task-state.js";
import { ActiveSegmentPhase } from "../../../../contracts/src/titration-progress.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { deviceBoundarySettlement, reservedSyringeDevice, settledDispenseDevice } from "../../application/tasks/primitives/index.js";
import { matchesPublishedEntity } from "../../domain/published-entity.js";
import { projectTitrationAbort } from "../../application/tasks/titration/titration-abort-settlement.js";
import { TitrationSegmentContext, TitrationSegmentError, TitrationSegmentErrorCode } from "../../application/tasks/titration/titration-segment-context.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity, SimulationTitrationSegmentDraft } from "../../../../contracts/src/simulation-commit.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import type { SavedTitrationSegment } from "../../../../contracts/src/titration-segment.js";
import type { SavedVisionWindow } from "../../../../contracts/src/vision-window-commit.js";
import { isTitrationSegmentEffect, isTitrationSegmentNotSent, isTitrationSegmentReserve, segmentCorrelation } from "../../application/tasks/titration/titration-segment-effect-draft.js";
import { segmentExecutionUnit, unsentDevicePause, unsentSegmentDevice } from "../../application/tasks/titration/titration-segment-transition.js";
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
function segmentContext(before: EffectBefore, window: SavedVisionWindow, draft: SimulationTitrationSegmentDraft) {
  return TitrationSegmentContext.create({ ...before, window, request: draft.payload.request,
    execution_identity: { unit_id: draft.correlation.unit_id, operation_id: draft.correlation.operation_id }, now_ms: draft.payload.now_ms });
}
function segmentIdentity(draft: SimulationTitrationSegmentDraft, context: TitrationSegmentContext, pico_request_id?: number) {
  const { window, request, execution_identity, device } = context.input;
  const generation = device.value.communication_generation;
  if (!generation || !sameValue(draft.payload.binding, window.commit.payload.binding) || !sameValue(draft.payload.request, request)) return false;
  const correlation = segmentCorrelation({ ...draft.payload, commit_id: draft.commit_id, execution_identity, communication_generation: generation,
    ...(pico_request_id !== undefined && { pico_request_id }) });
  return draft.payload.window_commit_id === window.commit.commit_id && sameValue(draft.correlation, correlation)
    && sameValue(draft.settlement_keys, [singleMemberSettlementKey(execution_identity.operation_id, draft.payload.phase)]);
}

function reserveChangesMatch(context: TitrationSegmentContext, draft: SimulationTitrationSegmentDraft) {
  const { task, device, progress, steps, input } = context, unit = segmentExecutionUnit(context), next = draft.changes[0].replacement.value;
  const reserved_steps = steps.toString(), request = input.request, value = task.value;
  const active_segment = { request_id: request.request_id, logical_operation_id: request.logical_operation_id, operation_id: unit.operation_id,
    unit_id: unit.unit_id, dose_epoch: request.dose_epoch, reserved_steps, phase: ActiveSegmentPhase.Reserved };
  const budgets = value.budgets.map((item, index) => index === context.budget_index ? { ...item, reserved_steps: (BigInt(item.reserved_steps) + steps).toString() } : item);
  return sameValue(next, { ...value, task_version: value.task_version + 1, progress_seq: value.progress_seq + 1, updated_at: new Date(input.now_ms).toISOString(),
    budgets, inflight_unit: unit, progress: { ...progress, dose_epoch: null, pending_unit_id: unit.unit_id, reserved_steps, active_segment, dependency_versions: unit.dependency_versions } })
    && sameValue(draft.changes[1].replacement, reservedSyringeDevice(device, context.path))
    && sameValue(draft.input_event_ids, [input.window.receipt.event_id]);
}

function settledTaskMatches(current: EffectBefore, draft: SimulationTitrationSegmentDraft, context: TitrationSegmentContext,
  unit: ReturnType<typeof segmentExecutionUnit>, status: TaskStatus, steps: bigint, devicePause?: TaskPause) {
  const value = current.task.value, entity = draft.changes[0].replacement, updated_at = new Date(draft.payload.now_ms).toISOString();
  const used_steps = (BigInt(context.progress.used_steps) + steps).toString();
  const progress = { ...unit.next_progress, used_steps, dependency_versions: context.dependencies(draft.changes[1].replacement) };
  const budgets = value.budgets.map((item, index) => index === context.budget_index
    ? { ...item, used_steps, reserved_steps: (BigInt(item.reserved_steps) - context.steps).toString() } : item);
  const pause = devicePause ?? (status === TaskStatus.Paused && value.pause ? { ...value.pause,
    required_items: [{ kind: TaskRequirementKind.VisionReady, vision_session_id: progress.vision_session_id }] } : null);
  return sameValue(entity.value, { ...value, status, pause, updated_at, progress, budgets, inflight_unit: null,
    progress_seq: value.progress_seq + 1, task_version: value.task_version + 1, finished_at: status === TaskStatus.Cancelled ? updated_at : null });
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
  reserveConflict(window_id: string, operation_id: string): boolean { return this.consumedWindows.has(window_id) || this.operations.has(operation_id); }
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
    const context = segmentContext(beforeFor(state.entities, draft), window, draft);
    return segmentIdentity(draft, context) && reserveChangesMatch(context, draft);
  }
  matchesSettle(state: State, draft: SimulationTitrationSegmentDraft): boolean {
    const entry = this.records.get(draft.payload.request.request_id);
    if (!entry || entry.settle) return false;
    const reserve = entry.reserve.commit, current = beforeFor(state.entities, reserve);
    const status = deviceBoundarySettlement(reserve.changes[0].replacement, current.task);
    if (status === null || draft.payload.now_ms < Date.parse(current.task.value.updated_at)) return false;
    const exactDevice = matchesPublishedEntity(current.device, reserve.changes[1].replacement);
    const context = segmentContext(entry.before, entry.window, reserve);
    const unit = reserve.changes[0].replacement.value.inflight_unit as ReturnType<typeof segmentExecutionUnit>;
    if (isTitrationSegmentNotSent(draft)) {
      const pause = draft.changes[0].replacement.value.pause?.reason === PauseReason.DeviceNotReady
        ? unsentDevicePause(draft.commit_id, context.progress.action_id) : undefined;
      return status === TaskStatus.Running && (exactDevice || !!pause)
        && this.matchesNotSent(state, draft, entry, context, current)
        && settledTaskMatches(current, draft, context, unit, pause ? TaskStatus.Paused : status, 0n, pause);
    }
    if (!exactDevice) return false;
    const result = this.resolveTerminal(state, draft, entry, context, unit, current);
    if (!result) return false;
    return this.matchesTerminalResult(draft, result) && settledTaskMatches(current, draft, context, unit, status, result.steps);
  }
  private matchesTerminalResult(draft: SimulationTitrationSegmentDraft, result: { device: EffectBefore["device"]; eventIds: readonly string[] }): boolean {
    return sameValue(draft.changes[1].replacement, result.device) && sameValue(draft.input_event_ids, result.eventIds);
  }
  private resolveTerminal(state: State, draft: SimulationTitrationSegmentDraft, entry: StoredSegment, context: TitrationSegmentContext,
    unit: ReturnType<typeof segmentExecutionUnit>, current: EffectBefore) {
    const original = entry.reserve.commit, { request } = original.payload;
    const facts = new Map([...state.facts].filter(([, value]) => value.draft.correlation.request_id === request.request_id
      && value.draft.correlation.vision_session_id === request.vision_session_id && value.draft.correlation.logical_operation_id === request.logical_operation_id));
    const evidence = reservedEffectEvidence(facts, original.correlation, draft.input_event_ids[0], { commit_id: original.commit_id,
      receipt: entry.reserve.receipt, snapshot: entry.before.task.value.snapshot, unit, resources: [DeviceResource.Syringe] });
    if (!evidence || evidence.binding.service_instance_id !== entry.window.commit.payload.binding.service_instance_id) return null;
    if (!segmentIdentity(draft, context, evidence.binding.pico_request_id)) return null;
    const controlId = draft.input_event_ids[1];
    if (controlId) {
      const control = titrationAbortEvidence(facts, original.correlation, controlId, evidence);
      return control && projectTitrationAbort(context, current.device, evidence.binding, { original: evidence.saved, control });
    }
    const device = settledDispenseDevice(context, current.device, unit, evidence.binding, evidence.saved, draft.commit_id);
    return { device, steps: context.steps, eventIds: [evidence.saved.fact.event_id] };
  }
  private matchesNotSent(state: State, draft: SimulationTitrationSegmentDraft, entry: StoredSegment, context: TitrationSegmentContext, current: EffectBefore): boolean {
    const { commit, receipt } = entry.reserve;
    if ([...state.facts.values()].some(fact => fact.draft.payload.operation_id === commit.correlation.operation_id)) return false;
    return segmentIdentity(draft, context) && sameValue(draft.input_event_ids, [receipt.event_id])
      && sameValue(draft.changes[1].replacement, unsentSegmentDevice(entry.before.device, current.device, commit.changes[1].replacement));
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
