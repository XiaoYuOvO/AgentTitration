export enum JournalWriterErrorCode {
  RecordSeqExhausted = "record_seq_exhausted",
  FileOffsetExhausted = "file_offset_exhausted",
  OffsetMismatch = "offset_mismatch",
  FilePortThrew = "file_port_threw",
  SegmentPublicationFailed = "segment_publication_failed",
}
export enum JournalWriterPhase {
  Sequence = "sequence",
  Append = "append",
  Sync = "sync",
  Publication = "publication",
}
import { BusinessCommitPreparationStatus } from "./business-commit-state.js";
import { VisionObservationPreparationStatus } from "./vision-ready-ledger.js";
import { VisionProjectCreateDraftSchema } from "../../../../contracts/src/vision-project-create.js";
import type { VisionProjectCreateDraft } from "../../../../contracts/src/vision-project-create.js";
import { ReconciliationSubmitDraftSchema } from "../../../../contracts/src/reconciliation-submit.js";
import type { ReconciliationSubmitDraft } from "../../../../contracts/src/reconciliation-submit.js";
import type { ReconciliationScope } from "../../../../contracts/src/reconciliation-query.js";
import type { ReconciliationSubmitInput } from "../../../../contracts/src/reconciliation-submit.js";
import { TitrationVisionSession } from "../../application/tasks/titration-vision-session.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { VisionReady, VisionBinding } from "../../../../contracts/src/vision-session.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { ResumeVisionWindowIdentitySchema, VisionContextOperation, VisionWindowIdentitySchema } from "../../../../contracts/src/vision-window-commit.js";
import type { ResumeVisionWindowIdentity, VisionWindowIdentity } from "../../../../contracts/src/vision-window-commit.js";
import { isResumeVisionWindow, prepareTitrationResumeWindow, savedResumeWindowIdentity } from "../../application/tasks/prepare-titration-resume-window.js";
import { prepareVisionWindowCommit } from "../../application/tasks/prepare-vision-window.js";
import { isAtomicBudgetRevision, prepareAtomicBudgetRevision } from "../../application/tasks/prepare-atomic-budget-revision.js";
import type { AtomicBudgetRevisionIdentity } from "../../application/tasks/prepare-atomic-budget-revision.js";
import type { TitrationBudgetRevisionInput } from "../../../../contracts/src/titration-budget-revision.js";
import { prepareNextVisionWindowCommit } from "../../application/tasks/prepare-next-vision-window.js";
import { prepareRefillVisionWindowCommit } from "../../application/tasks/prepare-refill-vision-window.js";
import { prepareFinalReviewResolution } from "../../application/tasks/resolve-titration-final-review.js";
import type { FinalReviewResolutionInput } from "../../application/tasks/resolve-titration-final-review.js";
import { prepareTitrationResidue } from "../../application/tasks/prepare-titration-residue.js";
import { completeTitration } from "../../application/tasks/complete-titration.js";
import type { TitrationCompletionIdentity } from "../../application/tasks/complete-titration.js";
import type { TitrationResidueIdentity } from "../../application/tasks/prepare-titration-residue.js";
import { FinalReviewOutcome, TitrationLifecycleOperation } from "../../../../contracts/src/titration-lifecycle-commit.js";
import { sameVisionScope } from "../../domain/vision-binding.js";
import { TitrationRefillWriteSchema } from "../../../../contracts/src/titration-refill.js";
import type { TitrationRefillWriteInput } from "../../../../contracts/src/titration-refill.js";
import { isTitrationRefill, prepareTitrationRefillCommit } from "../../application/tasks/titration-refill-commit.js";
import { TitrationSegmentWriteSchema } from "../../../../contracts/src/titration-segment.js";
import type { TitrationSegmentRequest, TitrationSegmentWriteInput } from "../../../../contracts/src/titration-segment.js";
import { TitrationSegmentReservation } from "../../application/tasks/titration-segment-transition.js";
import { isTitrationSegmentEffect, isTitrationSegmentNotSent, isTitrationSegmentReserve, titrationSegmentEffectDraft } from "../../application/tasks/titration-segment-effect-draft.js";
import { EffectCommitPhase } from "../../../../contracts/src/simulation-commit.js";
import { WriteRejectionCode, WriteOutcome } from "../../../../contracts/src/journal.js";
import { WriteStatus } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { FileStatus } from "../../ports/platform.js";
import { randomUUID } from "node:crypto";
import type { BusinessCommitDraft, CommitResult, DurableReceipt, FactDraft, StorageFault, WriteResult } from "../../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import type { SimulationBusinessEntity, SimulationBusinessPayload, SimulationTitrationSegmentDraft } from "../../../../contracts/src/simulation-commit.js";
import type { AtomicFilePort, FileHandle } from "../../ports/platform.js";
import type { AuthoritativeFactPort, SimulationBusinessPort } from "../../ports/storage.js";
import { BusinessCommitState, snapshotBusinessCommit, validateSimulationFact } from "./business-commit-state.js";
import type { BusinessRecordIdentity, CommitSnapshot, DurableFactDraft } from "./business-commit-state.js";
import type { JournalBoundary } from "./journal-codec.js";
import { GENESIS_HASH, JournalCodec, validateBoundary } from "./journal-codec.js";
import { SimulationJournalReplay } from "./simulation-journal-replay.js";
import { TailIsolationJournalState } from "./tail-isolation-journal.js";
import type { RecoveryCommitRequest } from "./business-recovery-matching.js";

const validateVisionProjectDraft = createValidator(VisionProjectCreateDraftSchema);
const validateReconciliationDraft = createValidator(ReconciliationSubmitDraftSchema);

import type { PublicationGeneration } from "./publication-types.js";

type JournalTarget = Readonly<{ handle: FileHandle; segment_id: string; generation?: PublicationGeneration }>;
export type JournalRolloverSource = JournalTarget & Readonly<{ boundary: DurableReceipt; offset: number }>;
export type JournalRollover = (source: JournalRolloverSource) => Promise<JournalTarget & Readonly<{ generation: PublicationGeneration }>>;

export type JournalWriterOptions = Readonly<{
  files: Pick<AtomicFilePort, "appendFull" | "sync">;
  handle: FileHandle;
  codec: JournalCodec;
  service_instance_id: string;
  segment_id: string;
  initial_offset: number;
  last_durable_boundary: DurableReceipt | null;
  storage_epoch: number;
  enable_local_task_commits?: boolean;
  enable_simulation_commits?: boolean;
  recovery_source?: SimulationJournalReplay;
  max_pending?: number;
  event_id?: () => string;
  recorded_at?: () => string;
  generation?: PublicationGeneration;
  rollover?: JournalRollover;
}>;

export type JournalWriterFault = StorageFault & Readonly<{ phase: JournalWriterPhase }>;

function matchesRecordBoundary(identity: BusinessRecordIdentity | null, previous: JournalBoundary): boolean {
  return identity === null || identity.previous === null || (identity.previous.record_seq === previous.record_seq && identity.previous.record_hash === previous.record_hash);
}
function validateBusinessStart(options: JournalWriterOptions): void {
  const enabled = options.enable_local_task_commits === true || options.enable_simulation_commits === true;
  if (enabled && (options.initial_offset !== 0 || options.last_durable_boundary !== null) && !options.recovery_source) {
    throw new Error("Business commits require an explicitly fresh journal or a recovery source.");
  }
  if (options.recovery_source && (options.enable_simulation_commits !== true || options.enable_local_task_commits === true || options.initial_offset !== 0)) {
    throw new Error("Recovery requires a fresh simulation journal segment.");
  }
}
const validWindowIdentity = createValidator(VisionWindowIdentitySchema), validSegmentWrite = createValidator(TitrationSegmentWriteSchema), validRefillWrite = createValidator(TitrationRefillWriteSchema);
const validResumeWindow = createValidator(ResumeVisionWindowIdentitySchema);
function connectedVisionBinding(session: TitrationVisionSession, binding_id: string): VisionBinding | null {
  try { return TitrationVisionSession.prototype.connectedBinding.call(session, binding_id); } catch { return null; }
}
function requiresVisionGuard(snapshot: CommitSnapshot): boolean {
  const draft = snapshot.draft;
  return draft.event_type === JournalEventType.VisionContextCommitted
    || (draft.event_type === JournalEventType.BudgetRevisionCommitted && isAtomicBudgetRevision(draft))
    || isTitrationSegmentReserve(draft) || isTitrationSegmentNotSent(draft) || isTitrationRefill(draft)
    || (draft.event_type === JournalEventType.TitrationLifecycleCommitted && draft.payload.operation === TitrationLifecycleOperation.ResolveFinalReview
      && draft.payload.outcome !== FinalReviewOutcome.Timeout);
}
function ownedVisionBinding(session: TitrationVisionSession, binding_id: string): VisionBinding | null {
  if (!(session instanceof TitrationVisionSession)) return null;
  try { const binding = TitrationVisionSession.prototype.status.call(session).binding; return binding?.binding_id === binding_id ? binding : null; }
  catch { return null; }
}
function currentVisionReady(session: TitrationVisionSession, binding_id: string): VisionReady | null {
  if (!(session instanceof TitrationVisionSession)) return null;
  try { const ready = TitrationVisionSession.prototype.ready.call(session, binding_id); return ready ? immutableCopy(ready) : null; }
  catch { return null; }
}
function writerState(options: JournalWriterOptions) {
  return options.recovery_source === undefined ? { business: new BusinessCommitState(), isolation: new TailIsolationJournalState() }
    : SimulationJournalReplay.claimRecoveryState(options.recovery_source, options.storage_epoch, options.last_durable_boundary, options.segment_id);
}
export class JournalWriter implements AuthoritativeFactPort, SimulationBusinessPort {
  private readonly business: BusinessCommitState;
  private readonly isolation: TailIsolationJournalState;
  private recoveryPending: boolean;
  private readonly options: JournalWriterOptions;
  private readonly maxPending: number;
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private offset: number;
  private epoch: number;
  private boundary: DurableReceipt | null;
  private target: JournalTarget;
  private lastRecorded: Readonly<{ time: number; day: string; offset: number }> | null = null;
  private fault: JournalWriterFault | null = null;
  private readonly faultController = new AbortController();
  readonly storageFaultSignal: AbortSignal = this.faultController.signal;
  readonly #segmentGuards = new Map<string, () => boolean>();

  constructor(options: JournalWriterOptions) {
    this.options = { ...options };
    this.target = { handle: options.handle, segment_id: options.segment_id, ...(options.generation ? { generation: options.generation } : {}) };
    this.offset = options.initial_offset;
    this.epoch = options.storage_epoch;
    this.boundary = options.last_durable_boundary ? { ...options.last_durable_boundary } : null;
    this.maxPending = options.max_pending ?? 128;
    if (!Number.isSafeInteger(this.offset) || this.offset < 0
      || !Number.isSafeInteger(this.epoch) || this.epoch < 1 || this.epoch === Number.MAX_SAFE_INTEGER
      || !Number.isSafeInteger(this.maxPending) || this.maxPending < 1) {
      throw new Error("Invalid journal writer limits or position.");
    }
    validateBoundary(this.boundary ?? { record_seq: 0, record_hash: GENESIS_HASH });
    for (const enabled of [options.enable_local_task_commits, options.enable_simulation_commits]) {
      if (enabled !== undefined && typeof enabled !== "boolean") throw new Error("Invalid business commit mode.");
    }
    validateBusinessStart(options);
    const state = writerState(options);
    this.business = state.business;
    this.isolation = state.isolation;
    this.recoveryPending = options.recovery_source !== undefined;
  }

  status(): Readonly<{ storage_epoch: number; fault: JournalWriterFault | null; last_durable_boundary: DurableReceipt | null; durable_offset: number; recovery_pending: boolean; pending_tail_isolations: number }> {
    return { storage_epoch: this.epoch, fault: this.fault, last_durable_boundary: this.boundary, durable_offset: this.offset,
      recovery_pending: this.recoveryPending, pending_tail_isolations: this.isolation.pending };
  }

  activeGeneration(): PublicationGeneration | undefined { return this.target.generation; }
  activeHandle(): FileHandle { return this.target.handle; }
  pendingWrites(): number { return this.pending; }
  unfinishedTaskIds(): string[] { return this.business.unfinishedTaskIds(); }

  readTask(task_id: string): SimulationTaskEntity | null {
    return this.business.readTask(task_id);
  }

  readDevice(device_id: string): SimulationDeviceEntity | null {
    return this.business.readDevice(device_id);
  }

  hasTaskUnitRegistration(task: SimulationTaskEntity): boolean {
    return this.business.hasTaskUnitRegistration(task, this.options.service_instance_id);
  }

  readInventory(source_id: string): SimulationInventoryEntity | null {
    return this.business.readInventory(source_id);
  }

  allowDeviceSend(): boolean { return [...this.#segmentGuards.values()].every(guard => guard()); }
  private priorSegmentRequest(binding: VisionBinding, request: TitrationSegmentRequest): CommitResult | null {
    if (this.business.readTitrationRefill(request.request_id) !== null) return this.rejected("Request is already registered for refill.");
    const prior = this.business.readTitrationSegment(request.request_id); if (prior === null) return null;
    return sameValue(request, prior.reserve.draft.payload.request) && sameVisionScope(binding, prior.reserve.draft.payload.binding)
      ? { status: WriteStatus.AlreadyCommitted, commit_id: prior.reserve.draft.commit_id, receipt: prior.reserve.receipt }
      : this.rejected("Finite segment request already has different content or binding.");
  }
  readTitrationRefill(request_id: string) { return this.business.readTitrationRefill(request_id); }
  readTitrationSegment(request_id: string) { return this.business.readTitrationSegment(request_id); }
  async reserveTitrationSegment(session: TitrationVisionSession, binding_id: string, input: TitrationSegmentWriteInput): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return denied;
    if (this.options.enable_simulation_commits !== true || this.recoveryPending) return this.rejected("Finite segments require an active simulation journal.");
    const checked = validSegmentWrite(input), binding = ownedVisionBinding(session, binding_id);
    if (!checked.valid || binding === null || binding.service_instance_id !== this.options.service_instance_id) return this.rejected("Valid finite segment input and genuine binding are required.");
    const captured = immutableCopy(checked.value), prior = this.priorSegmentRequest(binding, captured.request);
    if (prior !== null) return prior;
    if (!sameVisionScope(binding, connectedVisionBinding(session, binding_id))) return this.rejected("Current connected vision binding is required.");
    const window = this.business.readLatestVisionWindow(captured.request.task_id), task = this.business.readTask(captured.request.task_id), device = this.business.readDevice(binding.device_id);
    if (!window || !task || !device || !sameVisionScope(binding, window.draft.payload.binding) || window.receipt.storage_epoch !== this.epoch) return this.rejected("Current private window and entities are required.");
    try {
      const reservation = TitrationSegmentReservation.create({ task, device, window, request: captured.request, execution_identity: captured.execution_identity, now_ms: captured.now_ms });
      const generation = device.value.communication_generation; if (generation === null) return this.rejected("Finite segment communication generation is unavailable.");
      const draft = titrationSegmentEffectDraft(reservation.reservation, { ...captured, window_commit_id: window.draft.commit_id, binding: window.draft.payload.binding, communication_generation: generation });
      const snapshot = snapshotBusinessCommit(draft, true), { event_type, correlation, payload, ...fields } = snapshot.draft;
      this.validateDraft({ event_type, correlation, payload: { ...payload, ...fields } }, snapshot.record_identity);
      const guard = () => sameVisionScope(binding, connectedVisionBinding(session, binding_id));
      const result = await this.#commitSnapshot(snapshot, guard, () => sameVisionScope(binding, ownedVisionBinding(session, binding_id)));
      if (result.status === WriteStatus.Durable) this.#segmentGuards.set(reservation.unit.operation_id, guard);
      return result;
    } catch (error) { return this.rejected(error instanceof Error ? error.message : "Invalid finite segment reservation."); }
  }
  settleNotSentTitrationSegment(session: TitrationVisionSession, binding_id: string, draft: SimulationTitrationSegmentDraft): Promise<CommitResult> {
    const denied = this.admissionError();
    if (denied) return Promise.resolve(denied);
    if (this.options.enable_simulation_commits !== true || !isTitrationSegmentNotSent(draft)) {
      return Promise.resolve(this.rejected("An unsent simulation settlement is required."));
    }
    try {
      const snapshot = snapshotBusinessCommit(draft, true);
      const { event_type, correlation, payload, ...fields } = snapshot.draft;
      this.validateDraft({ event_type, correlation, payload: { ...payload, ...fields } }, snapshot.record_identity);
      const binding = immutableCopy(draft.payload.binding);
      const guard = () => binding.service_instance_id === this.options.service_instance_id
        && sameVisionScope(binding, connectedVisionBinding(session, binding_id));
      return this.#commitSnapshot(snapshot, guard);
    } catch (error) {
      return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid unsent segment settlement."));
    }
  }
  startTitrationRefill(session: TitrationVisionSession, binding_id: string, input: TitrationRefillWriteInput): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    if (this.options.enable_simulation_commits !== true || this.recoveryPending) return Promise.resolve(this.rejected("Refill requests require an active simulation journal."));
    const checked = validRefillWrite(input), binding = ownedVisionBinding(session, binding_id);
    if (!checked.valid || binding === null || binding.service_instance_id !== this.options.service_instance_id) return Promise.resolve(this.rejected("Valid refill identity and genuine binding are required."));
    const captured = immutableCopy(checked.value), prior = this.business.readTitrationRefill(captured.request.request_id);
    if (prior !== null) return Promise.resolve(sameValue(captured.request, prior.draft.payload.request) && sameVisionScope(binding, prior.draft.payload.binding)
      ? { status: WriteStatus.AlreadyCommitted, commit_id: prior.draft.commit_id, receipt: prior.receipt } : this.rejected("Refill request has different content or binding."));
    if (this.business.readTitrationSegment(captured.request.request_id) !== null) return Promise.resolve(this.rejected("Request is already registered as a finite segment."));
    return this.prepareRefill(session, binding_id, captured, binding);
  }
  private prepareRefill(session: TitrationVisionSession, binding_id: string, input: TitrationRefillWriteInput, binding: VisionBinding): Promise<CommitResult> {
    if (!sameVisionScope(binding, connectedVisionBinding(session, binding_id))) return Promise.resolve(this.rejected("Current connected vision binding is required."));
    const window = this.business.readLatestVisionWindow(input.request.task_id), task = this.business.readTask(input.request.task_id), device = this.business.readDevice(binding.device_id);
    if (!window || !task || !device || !sameVisionScope(binding, window.draft.payload.binding) || window.receipt.storage_epoch !== this.epoch) return Promise.resolve(this.rejected("Current private window and entities are required for refill."));
    try {
      const inventories = task.value.snapshot.sources.map(source => this.business.readInventory(source.source_id)).filter(value => value !== null);
      const draft = prepareTitrationRefillCommit({ task, device, inventories, window, request: input.request, now_ms: input.now_ms }, input), snapshot = snapshotBusinessCommit(draft, true);
      const { event_type, correlation, payload, ...fields } = snapshot.draft;
      this.validateDraft({ event_type, correlation, payload: { ...payload, ...fields } }, snapshot.record_identity);
      return this.#commitSnapshot(snapshot, () => sameVisionScope(binding, connectedVisionBinding(session, binding_id)), () => sameVisionScope(binding, ownedVisionBinding(session, binding_id)));
    } catch (error) { return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid refill request.")); }
  }
  readVisionReady(binding_id: string) { return this.business.readVisionReady(binding_id); }
  readLatestVisionReady(task_id: string) { return this.business.readLatestVisionReady(task_id); }
  readVisionWindow(commit_id: string) { return this.business.readVisionWindow(commit_id); }
  readLatestVisionWindow(task_id: string) { return this.business.readLatestVisionWindow(task_id); }
  openVisionWindow(session: TitrationVisionSession, binding_id: string, input: VisionWindowIdentity): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    if (this.options.enable_simulation_commits !== true || this.recoveryPending) return Promise.resolve(this.rejected("Vision windows require an active simulation journal."));
    const checked = validWindowIdentity(input), binding = ownedVisionBinding(session, binding_id);
    if (!checked.valid || binding === null || binding.service_instance_id !== this.options.service_instance_id) return Promise.resolve(this.rejected("Valid vision window identity and genuine session are required."));
    const identity = immutableCopy(checked.value), prior = this.business.readVisionWindow(identity.commit_id);
    if (prior !== null) {
      const draft = prior.draft, expected = { commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, dose_epoch: draft.payload.dose_epoch, now_ms: draft.payload.now_ms };
      return Promise.resolve(draft.payload.operation === VisionContextOperation.OpenWindow && sameValue(identity, expected) && sameValue(binding, draft.payload.binding)
        ? { status: WriteStatus.AlreadyCommitted, commit_id: draft.commit_id, receipt: prior.receipt }
        : this.rejected("Vision window commit identity already has different content."));
    }
    const ready = currentVisionReady(session, binding_id), saved = this.business.readLatestVisionReady(binding.task_id);
    if (ready === null || saved === null || !sameValue(ready, saved.ready) || saved.receipt.storage_epoch !== this.epoch) return Promise.resolve(this.rejected("Current vision readiness and latest durable fact must match."));
    const task = this.business.readTask(binding.task_id), device = this.business.readDevice(binding.device_id);
    if (task === null || device === null) return Promise.resolve(this.rejected("Vision window entities are unavailable."));
    try {
      const draft = prepareVisionWindowCommit({ task, device }, saved, identity), snapshot = snapshotBusinessCommit(draft, true);
      const { event_type, correlation, payload, ...fields } = snapshot.draft;
      this.validateDraft({ event_type, correlation, payload: { ...payload, ...fields } }, snapshot.record_identity);
      return this.#commitSnapshot(snapshot, () => sameValue(ready, currentVisionReady(session, binding_id)));
    } catch (error) { return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid vision window.")); }
  }

  reviseAndResumeTitration(session: TitrationVisionSession, binding_id: string, input: TitrationBudgetRevisionInput,
    identity: AtomicBudgetRevisionIdentity, authorize: () => boolean): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    if (this.options.enable_simulation_commits !== true || this.recoveryPending || !authorize())
      return Promise.resolve(this.rejected("Atomic revision requires an active authorized simulation journal."));
    const ready = currentVisionReady(session, binding_id);
    if (!ready || ready.binding.service_instance_id !== this.options.service_instance_id || ready.binding.task_id !== input.task_id)
      return Promise.resolve(this.rejected("Current vision readiness is required for atomic revision."));
    const task = this.business.readTask(input.task_id), device = this.business.readDevice(ready.binding.device_id);
    if (!task || !device) return Promise.resolve(this.rejected("Budget revision entities are unavailable."));
    try {
      const snapshot = snapshotBusinessCommit(prepareAtomicBudgetRevision({ task, device }, input, identity, ready), true);
      const { event_type, correlation, payload, ...fields } = snapshot.draft;
      this.validateDraft({ event_type, correlation, payload: { ...payload, ...fields } }, snapshot.record_identity);
      return this.#commitSnapshot(snapshot, () => authorize() && sameValue(ready, currentVisionReady(session, binding_id)));
    } catch (error) { return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid atomic revision.")); }
  }

  resumeTitrationWindow(session: TitrationVisionSession, binding_id: string, input: ResumeVisionWindowIdentity): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    if (this.options.enable_simulation_commits !== true || this.recoveryPending) return Promise.resolve(this.rejected("Resume requires an active simulation journal."));
    const checked = validResumeWindow(input), binding = ownedVisionBinding(session, binding_id);
    if (!checked.valid || binding === null || binding.service_instance_id !== this.options.service_instance_id) return Promise.resolve(this.rejected("Valid resume identity and genuine session required."));
    const identity = immutableCopy(checked.value), prior = this.business.readVisionWindow(identity.commit_id);
    if (prior !== null) {
      const { draft, receipt } = prior;
      return Promise.resolve(isResumeVisionWindow(draft) && sameValue(identity, savedResumeWindowIdentity(draft)) && sameValue(binding, draft.payload.binding)
        ? { status: WriteStatus.AlreadyCommitted, commit_id: draft.commit_id, receipt }
        : this.rejected("Resume window commit identity already has different content."));
    }
    const ready = currentVisionReady(session, binding_id), saved = this.business.readLatestVisionReady(binding.task_id);
    const task = this.business.readTask(binding.task_id), device = this.business.readDevice(binding.device_id);
    if (!ready || !saved || !task || !device || !sameValue(ready, saved.ready) || saved.receipt.storage_epoch !== this.epoch)
      return Promise.resolve(this.rejected("Current entities and durable readiness are required to resume."));
    try {
      const snapshot = snapshotBusinessCommit(prepareTitrationResumeWindow({ task, device }, saved, identity), true);
      const { event_type, correlation, payload, ...fields } = snapshot.draft;
      this.validateDraft({ event_type, correlation, payload: { ...payload, ...fields } }, snapshot.record_identity);
      return this.#commitSnapshot(snapshot, () => sameValue(ready, currentVisionReady(session, binding_id)));
    } catch (error) { return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid resume window.")); }
  }

  openNextVisionWindow(session: TitrationVisionSession, binding_id: string, segment_request_id: string, input: VisionWindowIdentity): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    if (this.options.enable_simulation_commits !== true || this.recoveryPending) return Promise.resolve(this.rejected("Next vision windows require an active simulation journal."));
    const checked = validWindowIdentity(input), binding = ownedVisionBinding(session, binding_id);
    if (!checked.valid || binding === null || binding.service_instance_id !== this.options.service_instance_id) return Promise.resolve(this.rejected("Valid next window identity and genuine session are required."));
    const identity = immutableCopy(checked.value), prior = this.business.readVisionWindow(identity.commit_id);
    if (prior !== null) {
      const draft = prior.draft, expected = { commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, dose_epoch: draft.payload.dose_epoch, now_ms: draft.payload.now_ms };
      return Promise.resolve(draft.payload.operation === VisionContextOperation.NextWindow && draft.payload.segment_request_id === segment_request_id
        && sameValue(identity, expected) && sameVisionScope(binding, draft.payload.binding)
        ? { status: WriteStatus.AlreadyCommitted, commit_id: draft.commit_id, receipt: prior.receipt } : this.rejected("Next window commit has different content."));
    }
    return this.prepareNextWindow(session, binding_id, segment_request_id, identity, binding);
  }
  private prepareNextWindow(session: TitrationVisionSession, binding_id: string, segment_request_id: string, identity: VisionWindowIdentity, binding: VisionBinding): Promise<CommitResult> {
    if (!sameVisionScope(binding, connectedVisionBinding(session, binding_id))) return Promise.resolve(this.rejected("Current connected vision binding is required."));
    const saved = this.business.readTitrationSegment(segment_request_id), task = this.business.readTask(binding.task_id), device = this.business.readDevice(binding.device_id);
    if (!saved?.settle || !task || !device || saved.settle.receipt.storage_epoch !== this.epoch
      || !sameVisionScope(binding, saved.settle.draft.payload.binding)) return Promise.resolve(this.rejected("Current complete private segment and entities are required."));
    try {
      const draft = prepareNextVisionWindowCommit({ task, device }, saved, identity), snapshot = snapshotBusinessCommit(draft, true);
      const { event_type, correlation, payload, ...fields } = snapshot.draft;
      this.validateDraft({ event_type, correlation, payload: { ...payload, ...fields } }, snapshot.record_identity);
      return this.#commitSnapshot(snapshot, () => sameVisionScope(binding, connectedVisionBinding(session, binding_id)));
    } catch (error) { return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid next vision window.")); }
  }

  openRefillVisionWindow(session: TitrationVisionSession, binding_id: string, refill_request_id: string, valve_operation_id: string,
    input: VisionWindowIdentity): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    if (this.options.enable_simulation_commits !== true || this.recoveryPending) return Promise.resolve(this.rejected("Refill vision windows require an active simulation journal."));
    const checked = validWindowIdentity(input), binding = ownedVisionBinding(session, binding_id);
    if (!checked.valid || binding === null || binding.service_instance_id !== this.options.service_instance_id) return Promise.resolve(this.rejected("Valid refill window identity and genuine session are required."));
    const identity = immutableCopy(checked.value), prior = this.business.readVisionWindow(identity.commit_id);
    if (prior !== null) {
      const { draft } = prior, expected = { commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, dose_epoch: draft.payload.dose_epoch, now_ms: draft.payload.now_ms };
      return Promise.resolve(draft.payload.operation === VisionContextOperation.RefillWindow && draft.payload.refill_request_id === refill_request_id
        && draft.payload.valve_operation_id === valve_operation_id && sameValue(identity, expected) && sameVisionScope(binding, draft.payload.binding)
        ? { status: WriteStatus.AlreadyCommitted, commit_id: draft.commit_id, receipt: prior.receipt } : this.rejected("Refill window commit has different content."));
    }
    const connected = () => sameVisionScope(binding, connectedVisionBinding(session, binding_id));
    return this.prepareRefillWindow(binding, connected, refill_request_id, valve_operation_id, identity);
  }

  private prepareRefillWindow(binding: VisionBinding, connected: () => boolean, refill_request_id: string, valve_operation_id: string,
    identity: VisionWindowIdentity): Promise<CommitResult> {
    if (!connected()) return Promise.resolve(this.rejected("Current connected vision binding is required."));
    const basis = this.business.readRefillWindowBasis(refill_request_id, valve_operation_id);
    const task = this.business.readTask(binding.task_id), device = this.business.readDevice(binding.device_id);
    if (!basis || !task || !device || basis.refill.receipt.storage_epoch !== this.epoch
      || basis.valve.receipt.storage_epoch !== this.epoch || !sameVisionScope(binding, basis.refill.draft.payload.binding))
      return Promise.resolve(this.rejected("Current private refill, valve settlement and entities are required."));
    try {
      const snapshot = snapshotBusinessCommit(prepareRefillVisionWindowCommit({ task, device }, basis.refill, basis.valve, identity), true);
      const { event_type, correlation, payload, ...fields } = snapshot.draft;
      this.validateDraft({ event_type, correlation, payload: { ...payload, ...fields } }, snapshot.record_identity);
      return this.#commitSnapshot(snapshot, connected);
    } catch (error) { return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid refill vision window.")); }
  }

  resolveTitrationFinalReview(session: TitrationVisionSession, binding_id: string, start_event_id: string,
    input: FinalReviewResolutionInput): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    if (this.options.enable_simulation_commits !== true || this.recoveryPending || input.outcome === FinalReviewOutcome.Timeout) {
      return Promise.resolve(this.rejected("Vision conclusions require an active simulation journal."));
    }
    const saved = this.business.readFinalReview(start_event_id);
    if (!saved || saved.receipt.storage_epoch !== this.epoch) return Promise.resolve(this.rejected("Current durable final review required."));
    const binding = saved.draft.payload.binding;
    const connected = () => sameVisionScope(binding, connectedVisionBinding(session, binding_id));
    const task = this.business.readTask(binding.task_id);
    if (!task || !connected()) return Promise.resolve(this.rejected("Current task and connected final review binding required."));
    try {
      const snapshot = snapshotBusinessCommit(prepareFinalReviewResolution(task, saved, input), true);
      const { event_type, correlation, payload, ...fields } = snapshot.draft;
      this.validateDraft({ event_type, correlation, payload: { ...payload, ...fields } }, snapshot.record_identity);
      return this.#commitSnapshot(snapshot, connected);
    } catch (error) { return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid final review resolution.")); }
  }

  timeoutTitrationFinalReview(start_event_id: string, input: Omit<FinalReviewResolutionInput, "outcome">): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    const saved = this.business.readFinalReview(start_event_id);
    if (saved === null || this.recoveryPending) return Promise.resolve(this.rejected("Current durable final review required."));
    const task = this.business.readTask(saved.draft.payload.binding.task_id);
    if (task === null) return Promise.resolve(this.rejected("Final review task is unavailable."));
    try { return this.commit(prepareFinalReviewResolution(task, saved, { ...input, outcome: FinalReviewOutcome.Timeout })); }
    catch (error) { return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid final review timeout.")); }
  }

  checkTitrationResidue(endpoint_event_id: string, identity: TitrationResidueIdentity): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    const saved = this.business.readTitrationEndpoint(endpoint_event_id);
    if (saved === null || this.recoveryPending) return Promise.resolve(this.rejected("Current confirmed titration endpoint required."));
    const binding = saved.draft.payload.binding;
    const task = this.business.readTask(binding.task_id), device = this.business.readDevice(binding.device_id);
    if (!task || !device) return Promise.resolve(this.rejected("Titration residue entities are unavailable."));
    try { return this.commit(prepareTitrationResidue({ task, device }, saved, identity)); }
    catch (error) { return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid titration residue check.")); }
  }

  completeTitration(endpoint_event_id: string, identity: TitrationCompletionIdentity): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    const endpoint = this.business.readTitrationEndpoint(endpoint_event_id);
    if (endpoint === null || this.recoveryPending) return Promise.resolve(this.rejected("Current confirmed titration endpoint required."));
    const { task_id, device_id } = endpoint.draft.payload.binding;
    const task = this.business.readTask(task_id), device = this.business.readDevice(device_id), lift = this.business.readPositionAnchor(task_id);
    if (!task || !device || !lift) return Promise.resolve(this.rejected("Completed titration lift required."));
    try { return this.commit(completeTitration({ task, device }, endpoint, lift, identity)); }
    catch (error) { return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid titration completion.")); }
  }

  recordVisionReady(session: TitrationVisionSession, binding_id: string): Promise<WriteResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    if (this.options.enable_simulation_commits !== true || this.recoveryPending) return Promise.resolve(this.rejected("Vision observations require an active simulation journal."));
    const ready = currentVisionReady(session, binding_id);
    if (ready === null) return Promise.resolve(this.rejected("Current trusted vision readiness is required."));
    return this.enqueue(async () => {
      if (this.fault) return this.fault;
      if (this.recoveryPending || !sameValue(ready, currentVisionReady(session, binding_id))) return this.rejected("Vision readiness changed before recording.");
      const prepared = this.business.prepareVisionReady(ready, this.options.service_instance_id);
      if (prepared.status !== VisionObservationPreparationStatus.Prepared) return prepared;
      const result = await this.append(prepared.draft);
      if (result.status === WriteStatus.Durable) prepared.publish(result.receipt);
      return result;
    });
  }

  recordVisionProject(draft: VisionProjectCreateDraft, authorized: () => boolean): Promise<WriteResult> {
    const denied = this.admissionError();
    if (denied) return Promise.resolve(denied);
    const checked = validateVisionProjectDraft(structuredClone(draft));
    if (!checked.valid || this.options.enable_simulation_commits !== true) return Promise.resolve(this.rejected("Invalid project creation draft."));
    return this.enqueue(async () => {
      if (this.fault) return this.fault;
      const project = checked.value.payload.project;
      if (this.recoveryPending || !authorized() || this.business.hasVisionProject(project.vision_project_id)) {
        return this.rejected("Project creation requires a fresh identity and an available project ID.");
      }
      const result = await this.append(checked.value);
      if (result.status === WriteStatus.Durable) this.business.publishVisionProject(project);
      return result;
    });
  }

  readVisionProjects() { return this.business.readVisionProjects(); }
  readReconciliation(reconciliation_id?: string) { return this.business.readReconciliation(reconciliation_id, this.options.service_instance_id); }
  listReconciliations(scope: ReconciliationScope) { return this.business.listReconciliations(scope); }
  checkReconciliation(input: ReconciliationSubmitInput) { return this.business.checkReconciliation(input, this.options.service_instance_id); }

  recordReconciliation(draft: ReconciliationSubmitDraft, authorized: () => boolean): Promise<WriteResult> {
    const denied = this.admissionError();
    if (denied) return Promise.resolve(denied);
    const checked = validateReconciliationDraft(structuredClone(draft));
    if (!checked.valid || this.options.enable_simulation_commits !== true) return Promise.resolve(this.rejected("Invalid reconciliation draft."));
    return this.enqueue(async () => {
      if (this.fault) return this.fault;
      if (this.recoveryPending || !authorized()) return this.rejected("Reconciliation requires current authorization and verified storage.");
      const input = checked.value.payload;
      if (this.checkReconciliation(input) !== null) {
        return { status: WriteStatus.Rejected, code: WriteRejectionCode.VersionConflict, message: "Published reconciliation case changed." };
      }
      const recorded_at = this.recordedAt();
      const result = await this.append(checked.value, null, recorded_at);
      if (result.status === WriteStatus.Durable) {
        this.business.publishReconciliation(input, result.receipt, this.options.service_instance_id, recorded_at);
      }
      return result;
    });
  }

  recordTailIsolation(evidence_id: string): Promise<WriteResult> {
    const denied = this.admissionError();
    if (denied) return Promise.resolve(denied);
    return this.enqueue(async () => {
      if (this.fault) return this.fault;
      const receipt = this.isolation.receipt(evidence_id);
      if (receipt) return { status: WriteStatus.Durable, receipt };
      if (!this.recoveryPending) return this.rejected("Tail isolation requires a recovery session.");
      const prepared = this.isolation.prepare(evidence_id, this.boundary ?? { record_seq: 0, record_hash: GENESIS_HASH });
      if (!prepared) return this.rejected("Tail isolation evidence is not available at this boundary.");
      const result = await this.append(prepared.draft);
      if (result.status === WriteStatus.Durable) prepared.publish(result.receipt);
      return result;
    });
  }

  recordFact(draft: FactDraft): Promise<WriteResult> {
    const denied = this.admissionError();
    if (denied) return Promise.resolve(denied);
    if (this.recoveryPending) return Promise.resolve(this.rejected("Recovery commit is required before recording facts."));
    let snapshot: unknown;
    let fact: DurableFactDraft | null = null;
    try {
      snapshot = this.options.codec.snapshotDraft(draft);
      if (snapshot === null || typeof snapshot !== "object" || !("event_type" in snapshot)
        || typeof snapshot.event_type !== "string"
        || !["send_intent", "protocol_registered", "device_observation"].includes(snapshot.event_type)) {
        return Promise.resolve(this.rejected("Business events cannot enter through the fact port."));
      }
      if (this.options.enable_simulation_commits === true) {
        const checked = validateSimulationFact(snapshot);
        if (!checked.valid) return Promise.resolve(this.rejected("Invalid closed simulation fact."));
        fact = checked.value;
      }
      this.validateDraft(snapshot);
    } catch (error) {
      return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid journal draft."));
    }
    return this.enqueue(async () => {
      if (fact && !this.business.acceptsFact(fact)) return this.rejected("A withdrawn segment cannot have device facts.");
      const result = await this.append(snapshot);
      if (result.status === WriteStatus.Durable && fact) this.business.rememberDurableFact(fact, result.receipt, this.options.service_instance_id);
      return result;
    });
  }

  commitRecovery(input: RecoveryCommitRequest): Promise<CommitResult> {
    const denied = this.admissionError();
    if (denied) return Promise.resolve(denied);
    if (!this.recoveryPending) return Promise.resolve(this.rejected("A recovery session is required."));
    try {
      return this.commit(this.business.recoveryCommit(input, this.boundary ?? { record_seq: 0, record_hash: GENESIS_HASH }));
    } catch (cause) { return Promise.resolve(this.rejected(cause instanceof Error ? cause.message : "Invalid recovery request.")); }
  }

  commit(draft: BusinessCommitDraft<SimulationBusinessEntity, SimulationBusinessPayload>): Promise<CommitResult> {
    const denied = this.admissionError();
    if (denied) return Promise.resolve(denied);
    const simulation = this.options.enable_simulation_commits === true;
    if (!simulation && this.options.enable_local_task_commits !== true) return Promise.resolve(this.rejected("Business commits are disabled."));
    let snapshot: CommitSnapshot;
    try {
      snapshot = snapshotBusinessCommit(draft, simulation);
      const { event_type, correlation, payload, ...fields } = snapshot.draft;
      this.validateDraft({ event_type, correlation, payload: { ...payload, ...fields } }, snapshot.record_identity);
    } catch (error) {
      return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid business commit."));
    }
    return this.#commitSnapshot(snapshot);
  }

  #priorSegment(snapshot: CommitSnapshot, ownerGuard: (() => boolean) | undefined): CommitResult | null {
    const draft = snapshot.draft; if (!isTitrationSegmentReserve(draft)) return null;
    const prior = this.business.readTitrationSegment(draft.payload.request.request_id); if (!prior) return null;
    if (ownerGuard === undefined || !ownerGuard() || !sameValue(draft.payload.request, prior.reserve.draft.payload.request)
      || !sameValue(draft.payload.binding, prior.reserve.draft.payload.binding)) return this.rejected("Finite segment request has different content or original binding.");
    return { status: WriteStatus.AlreadyCommitted, commit_id: prior.reserve.draft.commit_id, receipt: prior.reserve.receipt };
  }
  #priorRefill(snapshot: CommitSnapshot, ownerGuard: (() => boolean) | undefined): CommitResult | null {
    const draft = snapshot.draft; if (!isTitrationRefill(draft)) return null;
    const prior = this.business.readTitrationRefill(draft.payload.request.request_id); if (!prior) return null;
    if (ownerGuard === undefined || !ownerGuard() || !sameValue(draft.payload.request, prior.draft.payload.request)
      || !sameValue(draft.payload.binding, prior.draft.payload.binding)) return this.rejected("Refill request has different content or original binding.");
    return { status: WriteStatus.AlreadyCommitted, commit_id: prior.draft.commit_id, receipt: prior.receipt };
  }
  #commitSnapshot(snapshot: CommitSnapshot, visionGuard?: () => boolean, ownerGuard?: () => boolean): Promise<CommitResult> {
    if (requiresVisionGuard(snapshot) && visionGuard === undefined)
      return Promise.resolve(this.rejected("Vision windows and finite reservations require their dedicated live-session entry."));
    return this.enqueue(async () => {
      if (this.fault) return this.fault;
      const historical = this.#priorSegment(snapshot, ownerGuard) ?? this.#priorRefill(snapshot, ownerGuard); if (historical) return historical;
      if (visionGuard !== undefined && !visionGuard()) {
        const prior = this.business.prepare(snapshot);
        return prior.status === WriteStatus.AlreadyCommitted ? prior : this.rejected("Vision readiness changed before window preparation.");
      }
      const prepared = this.business.prepare(snapshot);
      if (prepared.status !== BusinessCommitPreparationStatus.Ready) return prepared;
      if (this.recoveryPending && snapshot.draft.event_type !== JournalEventType.RecoveryCommitted) return this.rejected("A recovery commit is required before business writes.");
      if (this.isolation.pending > 0) return this.rejected("Tail isolation records are required before recovery.");
      if (visionGuard !== undefined && !visionGuard()) return this.rejected("Vision readiness changed before window append.");
      const result = await this.append(prepared.record_draft, prepared.record_identity);
      if (result.status === WriteStatus.Durable) {
        prepared.publish(result.receipt);
        this.#completeSegmentGuard(snapshot);
        this.recoveryPending = false;
      }
      return result;
    });
  }

  #completeSegmentGuard(snapshot: CommitSnapshot): void {
    const draft = snapshot.draft;
    if (isTitrationSegmentEffect(draft) && draft.payload.phase === EffectCommitPhase.Settle) this.#segmentGuards.delete(draft.correlation.operation_id);
  }
  private admissionError(): WriteResult | null {
    if (this.fault) return this.fault;
    return this.pending >= this.maxPending ? this.rejected("Journal pending limit exceeded.") : null;
  }

  private validateDraft(draft: unknown, identity: BusinessRecordIdentity | null = null): void {
    this.options.codec.encode(draft, {
      record_seq: (identity?.previous?.record_seq ?? 0) + 1, prev_record_hash: identity?.previous?.record_hash ?? GENESIS_HASH,
      event_id: identity?.event_id ?? this.options.service_instance_id,
      recorded_at: "1970-01-01T00:00:00Z", service_instance_id: this.options.service_instance_id,
      segment_id: this.options.segment_id,
    });
  }

  private enqueue<R>(operation: () => Promise<R>): Promise<R> {
    this.pending += 1;
    const result = this.tail.then(operation);
    this.tail = result.then(() => { this.pending -= 1; }, () => { this.pending -= 1; });
    return result;
  }

  private recordedAt(): string { return this.options.recorded_at?.() ?? new Date().toISOString(); }

  private async append(draft: unknown, identity: BusinessRecordIdentity | null = null, recorded_at = this.recordedAt()): Promise<WriteResult> {
    if (this.fault) return this.fault;
    const clock = new Date(recorded_at);
    const stamp = { time: clock.getTime(), day: `${clock.getFullYear()}-${clock.getMonth()}-${clock.getDate()}`, offset: clock.getTimezoneOffset() };
    const { lastRecorded: previous, boundary } = this;
    if (this.options.rollover && !this.recoveryPending && boundary && previous && Number.isFinite(stamp.time)
      && (stamp.time < previous.time || stamp.day !== previous.day || stamp.offset !== previous.offset)) {
      const publication = await this.rollover(this.options.rollover, boundary, recorded_at);
      if (publication.status !== WriteStatus.Durable) return publication;
      this.lastRecorded = stamp;
    }
    const written = await this.appendAt(draft, identity, recorded_at);
    if (written.status === WriteStatus.Durable) this.lastRecorded = stamp;
    return written;
  }

  private async rollover(publish: JournalRollover, boundary: DurableReceipt, recorded_at: string): Promise<WriteResult> {
    const previous_segment_id = this.target.segment_id;
    let next;
    try { next = await publish({ ...this.target, boundary, offset: this.offset }); }
    catch { return this.fail(JournalWriterPhase.Publication, JournalWriterErrorCode.SegmentPublicationFailed, WriteOutcome.Uncertain, null); }
    this.target = next;
    this.offset = 0;
    const result = await this.appendAt({ event_type: JournalEventType.SegmentPublished, correlation: {},
      payload: { previous_segment_id, generation_id: next.generation.generation_id } }, null, recorded_at);
    return result.status === WriteStatus.Rejected
      ? this.fail(JournalWriterPhase.Publication, JournalWriterErrorCode.SegmentPublicationFailed, WriteOutcome.NotStarted, null) : result;
  }

  private async appendAt(draft: unknown, identity: BusinessRecordIdentity | null, recorded_at: string): Promise<WriteResult> {
    const previous = this.boundary ?? { record_seq: 0, record_hash: GENESIS_HASH };
    if (!matchesRecordBoundary(identity, previous)) return this.rejected("Recovery predecessor is no longer current.");
    if (previous.record_seq === Number.MAX_SAFE_INTEGER) {
      return this.fail(JournalWriterPhase.Sequence, JournalWriterErrorCode.RecordSeqExhausted, WriteOutcome.NotStarted, null);
    }
    let encoded;
    try {
      encoded = this.options.codec.encode(draft, {
        record_seq: previous.record_seq + 1,
        prev_record_hash: previous.record_hash,
        event_id: identity?.event_id ?? (this.options.event_id ?? randomUUID)(),
        recorded_at,
        service_instance_id: this.options.service_instance_id,
        segment_id: this.target.segment_id,
      });
    } catch (error) {
      return this.rejected(error instanceof Error ? error.message : "Invalid journal record.");
    }
    const expectedEnd = this.offset + encoded.bytes.length;
    if (!Number.isSafeInteger(expectedEnd)) {
      return this.fail(JournalWriterPhase.Append, JournalWriterErrorCode.FileOffsetExhausted, WriteOutcome.NotStarted, encoded.record.event_id);
    }
    let phase: JournalWriterPhase.Append | JournalWriterPhase.Sync = JournalWriterPhase.Append;
    try {
      const appended = await this.options.files.appendFull(this.target.handle, {
        expected_offset: this.offset, bytes: encoded.bytes,
      });
      if (appended.status === FileStatus.Fault) {
        return this.fail(JournalWriterPhase.Append, appended.error.code, appended.error.write_outcome, encoded.record.event_id);
      }
      if (appended.value.start_offset !== this.offset || appended.value.end_offset !== expectedEnd) {
        return this.fail(JournalWriterPhase.Append, JournalWriterErrorCode.OffsetMismatch, WriteOutcome.Uncertain, encoded.record.event_id);
      }
      phase = JournalWriterPhase.Sync;
      const synced = await this.options.files.sync(this.target.handle);
      if (synced.status === FileStatus.Fault) return this.fail(JournalWriterPhase.Sync, synced.error.code, WriteOutcome.Uncertain, encoded.record.event_id);
    } catch {
      return this.fail(phase, JournalWriterErrorCode.FilePortThrew, WriteOutcome.Uncertain, encoded.record.event_id);
    }
    this.offset = expectedEnd;
    this.boundary = Object.freeze({
      event_id: encoded.record.event_id,
      record_seq: encoded.record.record_seq,
      record_hash: encoded.record.record_hash,
      segment_id: encoded.record.segment_id,
      storage_epoch: this.epoch,
    });
    return { status: WriteStatus.Durable, receipt: this.boundary };
  }

  private rejected(message: string): WriteResult {
    return { status: WriteStatus.Rejected, code: WriteRejectionCode.Validation, message };
  }

  private fail(phase: JournalWriterPhase, code: string, write_outcome: WriteOutcome.NotStarted | WriteOutcome.Uncertain, attempted_event_id: string | null): JournalWriterFault {
    this.epoch += 1;
    this.fault = Object.freeze({
      status: WriteStatus.StorageFault as const, phase, code, write_outcome, attempted_event_id,
      last_durable_boundary: this.boundary, storage_epoch: this.epoch,
    });
    this.faultController.abort();
    return this.fault;
  }
}
