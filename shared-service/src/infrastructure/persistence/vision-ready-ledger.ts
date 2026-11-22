import { initialReadinessMatches } from "../../application/tasks/core/prepare-vision-window.js";
import { TitrationVisionError } from "../../application/actions/titration-vision-context.js";
import { TitrationSegmentError } from "../../application/tasks/titration/titration-segment-context.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { WriteRejectionCode, WriteStatus } from "../../../../contracts/src/journal.js";
import type { DurableReceipt, WriteResult } from "../../../../contracts/src/journal.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { VisionReadyObservationDraftSchema } from "../../../../contracts/src/vision-ready-observation.js";
import type { SavedVisionReady, VisionReadyObservationDraft } from "../../../../contracts/src/vision-ready-observation.js";
import type { VisionReady } from "../../../../contracts/src/vision-session.js";
import { VisionContextOperation, nextVisionWindowSettlementKey, refillVisionWindowSettlementKey, visionWindowSettlementKey } from "../../../../contracts/src/vision-window-commit.js";
import type { SavedVisionWindow, VisionWindowDraft } from "../../../../contracts/src/vision-window-commit.js";
import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { matchesTitrationStep, titrationEntity } from "./business-titration-step.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { VisionBinding } from "../../../../contracts/src/vision-session.js";
import { settledVisionBasis, requireExecutableVisionWindow } from "../../application/tasks/core/prepare-next-vision-window.js";
import { readyActionProgress, checkMechanical } from "../../application/tasks/core/prepare-refill-vision-window.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { SavedRefillValve } from "../../application/tasks/core/prepare-refill-vision-window.js";
import type { SavedTitrationEndpoint, SavedFinalReviewStart, TitrationFinalReviewStartDraft } from "../../../../contracts/src/titration-lifecycle-commit.js";
import type { SavedTitrationRefill } from "../../../../contracts/src/titration-refill.js";
import type { InitialVisionWindowDraft, NextVisionWindowDraft, RefillVisionWindowDraft, ResumeVisionWindowDraft } from "../../../../contracts/src/vision-window-commit.js";
import type { TitrationSegmentLedger } from "./titration-segment-ledger.js";
import { sameVisionScope } from "../../domain/vision-binding.js";
import { TitrationVisionContext } from "../../application/actions/titration-vision-context.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";

export enum VisionObservationPreparationStatus { Prepared = "prepared" }
export type PreparedVisionObservation = Readonly<{ status: VisionObservationPreparationStatus.Prepared; draft: VisionReadyObservationDraft; publish(receipt: DurableReceipt): void }>;
const validDraft = createValidator(VisionReadyObservationDraftSchema);
type Entities = ReadonlyMap<string, SimulationBusinessEntity>;
function windowStep(task: SimulationTaskEntity, device: SimulationDeviceEntity, draft: VisionWindowDraft,
  original: VisionBinding, events: readonly string[], settlement: string): boolean {
  const { payload, correlation } = draft, { binding, dose_epoch, now_ms, operation } = payload;
  if (!sameValue(binding, { ...original, task_version: task.value.task_version, device_version: device.version, progress_seq: task.value.progress_seq })
    || correlation.task_id !== binding.task_id || correlation.action_id !== binding.action_id || correlation.vision_session_id !== binding.vision_session_id) return false;
  const progress = operation === VisionContextOperation.RefillWindow ? { dose_epoch, stage: TitrationStage.Vision, refill_request: null, refill_stage: null } : { dose_epoch };
  const recordedTime = operation === VisionContextOperation.ResumeWindow ? now_ms : Math.max(now_ms, Date.parse(task.value.updated_at));
  return sameValue(draft.input_event_ids, events) && sameValue(draft.settlement_keys, [settlement])
    && matchesTitrationStep(task, draft.changes[0].replacement, recordedTime, progress, TaskStatus.Running, null);
}

function draftFor(ready: VisionReady): VisionReadyObservationDraft {
  const binding = ready.binding;
  const checked = validDraft({ event_type: JournalEventType.VisionReadyObserved, correlation: { task_id: binding.task_id,
    action_id: binding.action_id, vision_session_id: binding.vision_session_id }, payload: { ready } });
  if (!checked.valid || !ready.camera_ready || !ready.model_ready) throw new Error("Invalid vision readiness observation.");
  return immutableCopy(checked.value);
}
function matchesEntities(entities: Entities, ready: VisionReady, service_instance_id: string): boolean {
  const binding = ready.binding, task = entities.get(`task/${binding.task_id}`), device = entities.get(`device/${binding.device_id}`);
  if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device) return false;
  const context = TitrationVisionContext.forDelivery({ task, device });
  return sameValue(binding, context.binding(service_instance_id, binding.binding_id, binding.connection_id));
}
export type ReadRefillWindowBasis = (request_id: string, operation_id: string) => Readonly<{ refill: SavedTitrationRefill; valve: SavedRefillValve }> | null;
type WindowDraftMap = { [O in VisionContextOperation]: Extract<VisionWindowDraft, { payload: { operation: O } }> };
type WindowContext = Readonly<{ ledger: TitrationVisionState; entities: Entities; segments: Pick<TitrationSegmentLedger, "read">;
  readRefill: ReadRefillWindowBasis }>;
abstract class WindowHandler<O extends VisionContextOperation> { abstract matches(context: WindowContext, draft: WindowDraftMap[O]): boolean; }
class InitialWindowHandler extends WindowHandler<VisionContextOperation.OpenWindow> {
  override matches(context: WindowContext, draft: InitialVisionWindowDraft): boolean { return context.ledger.matchesInitialWindow(context.entities, draft); }
}
class NextWindowHandler extends WindowHandler<VisionContextOperation.NextWindow> {
  override matches(context: WindowContext, draft: NextVisionWindowDraft): boolean { return context.ledger.matchesNextWindow(context.entities, context.segments, draft); }
}
class RefillWindowHandler extends WindowHandler<VisionContextOperation.RefillWindow> {
  override matches(context: WindowContext, draft: RefillVisionWindowDraft): boolean { return context.ledger.matchesRefillWindow(context.entities, context.readRefill, draft); }
}
class ResumeWindowHandler extends WindowHandler<VisionContextOperation.ResumeWindow> {
  override matches(context: WindowContext, draft: ResumeVisionWindowDraft): boolean { return context.ledger.matchesResumeWindow(context.entities, draft); }
}
const windowHandlers: { readonly [O in VisionContextOperation]: WindowHandler<O> } = Object.freeze({
  [VisionContextOperation.OpenWindow]: new InitialWindowHandler(), [VisionContextOperation.NextWindow]: new NextWindowHandler(),
  [VisionContextOperation.RefillWindow]: new RefillWindowHandler(), [VisionContextOperation.ResumeWindow]: new ResumeWindowHandler(),
});
function matchesWindow<O extends VisionContextOperation>(operation: O, context: WindowContext, draft: WindowDraftMap[O]) {
  return windowHandlers[operation].matches(context, draft);
}
export class TitrationVisionState {
  private retiredBindings = new Set<string>();
  private observations = new Map<string, SavedVisionReady>();
  private latest = new Map<string, string>();
  private windows = new Map<string, SavedVisionWindow>();
  private latestWindow = new Map<string, string>();
  private keys = new Set<string>();
  private epochs = new Set<string>();
  hasEpoch(epoch: string): boolean { return this.epochs.has(epoch); }
  has(key: string): boolean { return this.keys.has(key); }
  private finalReviews = new Map<string, SavedFinalReviewStart>();
  private endpoints = new Map<string, SavedTitrationEndpoint>();
  rememberEndpoint(draft: SavedTitrationEndpoint["commit"], receipt: DurableReceipt): void {
    this.endpoints.set(receipt.event_id, immutableCopy({ commit: draft, receipt }));
  }
  readEndpoint(event_id: string): SavedTitrationEndpoint | null {
    const saved = this.endpoints.get(event_id);
    return saved ? structuredClone(saved) : null;
  }
  rememberFinalReview(draft: TitrationFinalReviewStartDraft, receipt: DurableReceipt): void {
    this.keys.add(draft.settlement_keys[0]);
    this.finalReviews.set(receipt.event_id, immutableCopy({ commit: draft, receipt }));
  }
  readFinalReview(event_id: string): SavedFinalReviewStart | null {
    const saved = this.finalReviews.get(event_id);
    return saved ? structuredClone(saved) : null;
  }
  readWindow(commit_id: string): SavedVisionWindow | null { const value = this.windows.get(commit_id); return value ? structuredClone(value) : null; }
  readLatestWindow(task_id: string): SavedVisionWindow | null { const id = this.latestWindow.get(task_id); return id === undefined ? null : this.readWindow(id); }
  matchesWindow(entities: Entities, segments: Pick<TitrationSegmentLedger, "read">, readRefill: ReadRefillWindowBasis, draft: VisionWindowDraft): boolean {
    try { return matchesWindow(draft.payload.operation, { ledger: this, entities, segments, readRefill }, draft); } catch (error) {
      if (error instanceof TitrationVisionError || error instanceof TitrationSegmentError) return false;
      throw error;
    }
  }
  matchesInitialWindow(entities: Entities, draft: InitialVisionWindowDraft): boolean {
    const binding = draft.payload.binding, saved = this.observations.get(binding.binding_id);
    if (saved === undefined || this.latest.get(binding.task_id) !== binding.binding_id || this.keys.has(visionWindowSettlementKey(binding.binding_id))
      || this.epochs.has(draft.payload.dose_epoch) || saved.receipt.event_id !== draft.payload.ready_event_id) return false;
    const task = titrationEntity(entities, EntityKind.Task, binding.task_id), device = titrationEntity(entities, EntityKind.Device, binding.device_id);

    const context = TitrationVisionContext.create({ task, device }), origin = saved.ready.binding;
    const current = context.binding(origin.service_instance_id, origin.binding_id, origin.connection_id);
    if (task.value.status !== TaskStatus.Running || !sameValue(current, binding) || !initialReadinessMatches(saved.ready, binding)) return false;
    return windowStep(task, device, draft, origin, [saved.receipt.event_id], visionWindowSettlementKey(binding.binding_id));
  }
  matchesResumeWindow(entities: Entities, draft: ResumeVisionWindowDraft): boolean {
    const { binding, dose_epoch, ready_event_id } = draft.payload;
    const saved = this.observations.get(binding.binding_id);
    if (!saved || this.latest.get(binding.task_id) !== binding.binding_id || saved.receipt.event_id !== ready_event_id
      || this.keys.has(visionWindowSettlementKey(binding.binding_id)) || this.epochs.has(dose_epoch)) return false;
    const task = titrationEntity(entities, EntityKind.Task, binding.task_id), device = titrationEntity(entities, EntityKind.Device, binding.device_id);

    const input = draft.payload.input, context = TitrationVisionContext.create({ task, device });
    if (!this.matchesResumeTask(task, input)) return false;
    if (!sameValue(saved.ready.binding, context.binding(binding.service_instance_id, binding.binding_id, binding.connection_id))) return false;
    return windowStep(task, device, draft, saved.ready.binding, [ready_event_id], visionWindowSettlementKey(binding.binding_id));
  }
  private matchesResumeTask(task: SimulationTaskEntity, input: ResumeVisionWindowDraft["payload"]["input"]): boolean {
    return task.value.status === TaskStatus.Paused && input.pause_id === task.value.pause?.pause_id && input.task_id === task.entity_id
      && input.expected_plan_revision === task.value.plan_revision && input.expected_task_version === task.value.task_version;
  }
  matchesNextWindow(entities: Entities, segments: Pick<TitrationSegmentLedger, "read">, draft: NextVisionWindowDraft): boolean {
    const payload = draft.payload, binding = payload.binding, saved = this.observations.get(binding.binding_id), segment = segments.read(payload.segment_request_id);
    if (!saved || !segment?.settle || this.latest.get(binding.task_id) !== binding.binding_id || !sameVisionScope(saved.ready.binding, binding)
      || this.keys.has(nextVisionWindowSettlementKey(payload.settlement_event_id)) || this.epochs.has(payload.dose_epoch)
      || segment.settle.receipt.event_id !== payload.settlement_event_id) return false;
    const task = titrationEntity(entities, EntityKind.Task, binding.task_id), device = titrationEntity(entities, EntityKind.Device, binding.device_id);

    const basis = settledVisionBasis({ task, device }, segment), definition = ValidatedTaskDefinition.create(task);
    if (!definition) return false;
    requireExecutableVisionWindow({ task, device }, basis.actionProgress, definition);
    return windowStep(task, device, draft, basis.settled.commit.payload.binding, [payload.settlement_event_id],
      nextVisionWindowSettlementKey(payload.settlement_event_id));
  }
  matchesRefillWindow(entities: Entities, readRefill: ReadRefillWindowBasis, draft: RefillVisionWindowDraft): boolean {
    const payload = draft.payload, binding = payload.binding, saved = this.readLatest(binding.task_id);
    if (!saved || !sameVisionScope(saved.ready.binding, binding) || this.epochs.has(payload.dose_epoch)
      || this.keys.has(refillVisionWindowSettlementKey(payload.refill_event_id))) return false;
    const basis = readRefill(payload.refill_request_id, payload.valve_operation_id);
    if (!basis || basis.refill.receipt.event_id !== payload.refill_event_id || basis.valve.receipt.event_id !== payload.settlement_event_id) return false;
    const task = titrationEntity(entities, EntityKind.Task, binding.task_id), device = titrationEntity(entities, EntityKind.Device, binding.device_id);

    const context = readyActionProgress({ task, device }, basis.refill, basis.valve);
    const origin = checkMechanical({ task, device }, basis.refill, context);
    return windowStep(task, device, draft, origin, [basis.refill.receipt.event_id, basis.valve.receipt.event_id],
      refillVisionWindowSettlementKey(basis.refill.receipt.event_id));
  }
  canRecordAtomicWindow(binding_id: string, dose_epoch: string): boolean {
    return !this.retiredBindings.has(binding_id) && !this.observations.has(binding_id) && !this.epochs.has(dose_epoch);
  }
  rememberAtomicWindow(draft: VisionWindowDraft, ready: VisionReady, receipt: DurableReceipt): void {
    this.rememberReady(ready, receipt);
    this.rememberWindow(draft, receipt);
  }
  rememberWindow(draft: VisionWindowDraft, receipt: DurableReceipt): void {
    this.windows.set(draft.commit_id, immutableCopy({ commit: draft, receipt })); this.latestWindow.set(draft.payload.binding.task_id, draft.commit_id);
    this.keys.add(draft.settlement_keys[0]); this.epochs.add(draft.payload.dose_epoch);
  }
  read(binding_id: string): SavedVisionReady | null { const value = this.observations.get(binding_id); return value ? structuredClone(value) : null; }
  readLatest(task_id: string): SavedVisionReady | null { const binding = this.latest.get(task_id); return binding === undefined ? null : this.read(binding); }
  checkpoint(expired: ReadonlySet<string>) {
    return {
      retiredBindings: [...this.retiredBindings, ...[...this.observations].filter(([, e]) => expired.has(e.ready.binding.task_id)).map(([id]) => id)],
      observations: [...this.observations].filter(([, entry]) => !expired.has(entry.ready.binding.task_id)),
      latest: [...this.latest].filter(([key]) => !expired.has(key)),
      windows: [...this.windows].filter(([, entry]) => !expired.has(entry.commit.payload.binding.task_id)),
      latestWindow: [...this.latestWindow].filter(([key]) => !expired.has(key)),
      keys: [...this.keys],
      epochs: [...this.epochs],
      finalReviews: [...this.finalReviews].filter(([, entry]) => !expired.has(entry.commit.correlation.task_id)),
      endpoints: [...this.endpoints].filter(([, entry]) => !expired.has(entry.commit.correlation.task_id)),
    };
  }
  restore(saved: ReturnType<TitrationVisionState["checkpoint"]>): void {
    this.retiredBindings = new Set(saved.retiredBindings);
    this.observations = new Map(saved.observations);
    this.latest = new Map(saved.latest);
    this.windows = new Map(saved.windows);
    this.latestWindow = new Map(saved.latestWindow);
    this.keys = new Set(saved.keys);
    this.epochs = new Set(saved.epochs);
    this.finalReviews = new Map(saved.finalReviews);
    this.endpoints = new Map(saved.endpoints);
  }
  fork(): TitrationVisionState {
    const copy = new TitrationVisionState(); copy.retiredBindings = new Set(this.retiredBindings); copy.observations = new Map(this.observations);
    copy.latest = new Map(this.latest); copy.windows = new Map(this.windows);
    copy.latestWindow = new Map(this.latestWindow); copy.keys = new Set(this.keys); copy.epochs = new Set(this.epochs);
    copy.finalReviews = new Map(this.finalReviews); copy.endpoints = new Map(this.endpoints); return copy;
  }
  prepare(entities: Entities, ready: VisionReady, service_instance_id: string): PreparedVisionObservation | WriteResult {
    try {
      const draft = draftFor(ready);
      if (!matchesEntities(entities, draft.payload.ready, service_instance_id)) throw new Error("Vision readiness does not match current entities and service.");
      if (this.retiredBindings.has(ready.binding.binding_id)) return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Vision binding belongs to a retired task." };
      const prior = this.observations.get(ready.binding.binding_id);
      if (prior !== undefined) return sameValue(prior.ready, draft.payload.ready) ? { status: WriteStatus.Durable, receipt: prior.receipt }
        : { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Vision binding already has a different observation." };
      return { status: VisionObservationPreparationStatus.Prepared, draft, publish: receipt => this.rememberReady(draft.payload.ready, receipt) };
    } catch (error) { return { status: WriteStatus.Rejected, code: WriteRejectionCode.Validation,
      message: error instanceof Error ? error.message : "Invalid vision readiness observation." }; }
  }
  private rememberReady(ready: VisionReady, receipt: DurableReceipt): void {
    const saved = immutableCopy({ ready, receipt });
    this.observations.set(ready.binding.binding_id, saved);
    this.latest.set(ready.binding.task_id, ready.binding.binding_id);
  }
  replay(entities: Entities, draft: VisionReadyObservationDraft, receipt: DurableReceipt, service_instance_id: string): void {
    const prepared = this.prepare(entities, draft.payload.ready, service_instance_id);
    if (prepared.status !== VisionObservationPreparationStatus.Prepared || !sameValue(prepared.draft, draft)) throw new Error("Vision observation does not match its verified prefix.");
    prepared.publish(receipt);
  }
}
