import { CalibrationEvidenceSchema, type CalibrationEvidence } from "../../../../contracts/src/calibration-disposition.js";
import { ClientPurpose } from "../../../../contracts/src/common.js";
import { labCommitRecords } from "./lab-commit-parts.js";
import type { HeartbeatWindow, HeartbeatFailure } from "../../../../contracts/src/heartbeat-journal.js";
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
import type { PrunedTaskView, RequestGetInput } from "../../../../contracts/src/service-requests.js";
import type { TaskLogEntry } from "../../../../contracts/src/task-log.js";
import { BusinessCommitPreparationStatus } from "./business-commit-state.js";
import { VisionObservationPreparationStatus } from "./vision-ready-ledger.js";
import type { FileReference } from "./file-verification.js";
import type { SavedVisionArtifact, VisionArtifactReport } from "../../../../contracts/src/vision-artifact.js";
import { matchesResultScope, type VisionResultReport } from "../../../../contracts/src/vision-result.js";
import { VisionProjectCommitDraftSchema } from "../../../../contracts/src/vision-project-create.js";
import { LabExportDraftSchema, type LabExportDraft } from "../../../../contracts/src/lab-data-export.js";
import { LabCommitDraftSchema, type LabCommitDraft } from "../../../../contracts/src/lab-data-commit.js";
import type { VisionProjectSnapshot } from "../../../../contracts/src/vision-project.js";
import type { VisionProjectCommitDraft } from "../../../../contracts/src/vision-project-create.js";
import { ReconciliationSubmitDraftSchema } from "../../../../contracts/src/reconciliation-submit.js";
import type { ReconciliationSubmitDraft } from "../../../../contracts/src/reconciliation-submit.js";
import type { ReconciliationScope } from "../../../../contracts/src/reconciliation-query.js";
import type { ReconciliationSubmitInput } from "../../../../contracts/src/reconciliation-submit.js";
import { TitrationVisionSession } from "../../application/tasks/titration/titration-vision-session.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { VisionReady, VisionBinding } from "../../../../contracts/src/vision-session.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { VisionContextOperation } from "../../../../contracts/src/vision-window-commit.js";
import type { ResumeVisionWindowIdentity, VisionWindowIdentity } from "../../../../contracts/src/vision-window-commit.js";
import { isResumeVisionWindow, prepareTitrationResumeWindow, savedResumeWindowIdentity } from "../../application/tasks/titration/prepare-titration-resume-window.js";
import { prepareVisionWindowCommit } from "../../application/tasks/core/prepare-vision-window.js";
import { isAtomicBudgetRevision, prepareAtomicBudgetRevision } from "../../application/tasks/core/prepare-atomic-budget-revision.js";
import type { AtomicBudgetRevisionIdentity } from "../../application/tasks/core/prepare-atomic-budget-revision.js";
import type { TitrationBudgetRevisionInput } from "../../../../contracts/src/titration-budget-revision.js";
import { prepareNextVisionWindowCommit } from "../../application/tasks/core/prepare-next-vision-window.js";
import { prepareRefillVisionWindowCommit } from "../../application/tasks/core/prepare-refill-vision-window.js";
import { prepareFinalReviewResolution } from "../../application/tasks/core/resolve-titration-final-review.js";
import type { FinalReviewResolutionInput } from "../../application/tasks/core/resolve-titration-final-review.js";
import { recordTitrationVisionControl } from "../../application/tasks/titration/record-titration-vision-control.js";
import type { SavedVisionControl, TitrationVisionControlInput } from "../../application/tasks/titration/record-titration-vision-control.js";
import { prepareTitrationResidue } from "../../application/tasks/titration/prepare-titration-residue.js";
import { completeTitration } from "../../application/tasks/core/complete-titration.js";
import type { TitrationCompletionIdentity } from "../../application/tasks/core/complete-titration.js";
import type { TitrationResidueIdentity } from "../../application/tasks/titration/prepare-titration-residue.js";
import { FinalReviewOutcome, TitrationLifecycleOperation } from "../../../../contracts/src/titration-lifecycle-commit.js";
import { sameVisionScope } from "../../domain/vision-binding.js";
import type { TitrationRefillWriteInput } from "../../../../contracts/src/titration-refill.js";
import { isTitrationRefill, prepareTitrationRefillCommit } from "../../application/tasks/titration/titration-refill-commit.js";
import type { TitrationSegmentRequest, TitrationSegmentWriteInput } from "../../../../contracts/src/titration-segment.js";
import { TitrationSegmentReservation } from "../../application/tasks/titration/titration-segment-transition.js";
import { isTitrationSegmentEffect, isTitrationSegmentNotSent, isTitrationSegmentReserve, isTitrationSegmentSettle, titrationSegmentEffectDraft } from "../../application/tasks/titration/titration-segment-effect-draft.js";
import { EffectCommitPhase } from "../../../../contracts/src/simulation-commit.js";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { FileStatus } from "../../ports/platform.js";
import { randomUUID } from "node:crypto";
import type { BusinessCommitDraft, CommitResult, DurableReceipt, FactDraft, StorageFault, WriteResult } from "../../../../contracts/src/journal.js";
import type { TitrationSegmentBatchFact, TitrationSegmentBatchInput, TitrationSegmentBatchResult } from "../../application/tasks/titration/titration-segment-execution.js";
import { WriteRejectionCode, WriteStatus } from "../../../../contracts/src/journal.js";
import { PauseReason, TaskStatus } from "../../../../contracts/src/task-state.js";
import { TitrationSegmentError } from "../../application/tasks/titration/titration-segment-context.js";
import { PumpContextError } from "../../application/actions/transfer/index.js";
import { SegmentValidationPhase } from "../../../../contracts/src/segment-validation.js";
import type { SavedPumpObservation } from "../../application/tasks/primitives/index.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import type { SimulationBusinessEntity, SimulationBusinessPayload, SimulationTitrationSegmentDraft } from "../../../../contracts/src/simulation-commit.js";
import type { AtomicFilePort, FileHandle } from "../../ports/platform.js";
import type { AuthoritativeFactPort, SimulationBusinessPort } from "../../ports/storage.js";
import { BusinessCommitState, snapshotBusinessCommit, validateSimulationFact } from "./business-commit-state.js";
import type { BusinessRecordIdentity, CommitSnapshot, DurableFactDraft } from "./business-commit-state.js";
import type { EncodedRecord, JournalBoundary } from "./journal-codec.js";
import type { EntityDeltaSources } from "./journal-entity-delta.js";
import { GENESIS_HASH, JournalCodec, validateBoundary } from "./journal-codec.js";
import { SimulationJournalReplay } from "./simulation-journal-replay.js";
import { TailQuarantineJournalState } from "./tail-isolation-journal.js";
import type { RecoveryCommitRequest } from "./business-recovery-matching.js";

const validateLabExport = createValidator(LabExportDraftSchema);
const validateLabCommit = createValidator(LabCommitDraftSchema);
const validateVisionProjectDraft = createValidator(VisionProjectCommitDraftSchema);
const validateReconciliationDraft = createValidator(ReconciliationSubmitDraftSchema);

import type { PublicationGeneration } from "./publication-types.js";

type JournalTarget = Readonly<{ handle: FileHandle; segment_id: string; generation?: PublicationGeneration }>;
type JournalClockStamp = Readonly<{ time: number; day: string; offset: number }>;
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
  retention?: Readonly<{ days: number; withLogRead<T>(operation: () => Promise<T>): Promise<T>; archived(id: string): readonly TaskLogEntry[]; retryCleanup(): Promise<void>;
    captureArtifacts(rows: readonly SavedVisionArtifact[]): Promise<readonly FileReference[]>;
    compact(source: JournalRolloverSource, expired: readonly PrunedTaskView[], business: ReturnType<BusinessCommitState["checkpoint"]>, artifacts: readonly FileReference[]): Promise<JournalTarget & {
      generation: PublicationGeneration; state: ReturnType<BusinessCommitState["checkpoint"]> }> }>;
  rollover?: JournalRollover;
  closedSegmentsPublished?: (segments: PublicationGeneration["closed_segments"]) => void;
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
function connectedVisionBinding(session: TitrationVisionSession, binding_id: string): VisionBinding | null {
  try { return TitrationVisionSession.prototype.connectedBinding.call(session, binding_id); } catch { return null; }
}
function requiresVisionGuard(snapshot: CommitSnapshot): boolean {
  const draft = snapshot.draft;
  return draft.event_type === JournalEventType.VisionContextCommitted
    || (draft.event_type === JournalEventType.BudgetRevisionCommitted && isAtomicBudgetRevision(draft))
    || isTitrationSegmentReserve(draft) || isTitrationSegmentNotSent(draft) || isTitrationRefill(draft)
    || (draft.event_type === JournalEventType.TitrationLifecycleCommitted && (draft.payload.operation === TitrationLifecycleOperation.RecordVisionControl
      || (draft.payload.operation === TitrationLifecycleOperation.ResolveFinalReview && draft.payload.outcome !== FinalReviewOutcome.Timeout)));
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
  return options.recovery_source === undefined ? { business: new BusinessCommitState(), isolation: new TailQuarantineJournalState() }
    : SimulationJournalReplay.takeRecoveryState(options.recovery_source, options.storage_epoch, options.last_durable_boundary, options.segment_id);
}
function segmentFailure(phase: SegmentValidationPhase, result: Exclude<WriteResult, { status: WriteStatus.Durable }>): { failure: TitrationSegmentBatchResult } {
  const failure = result.status === WriteStatus.Rejected ? { ...result, phase } : result;
  return { failure: { status: failure.status, failure } };
}
function segmentValidationError(error: unknown, fallback: string): Extract<WriteResult, { status: WriteStatus.Rejected }> {
  const recognized = error instanceof PumpContextError || error instanceof TitrationSegmentError;
  return { status: WriteStatus.Rejected, code: WriteRejectionCode.Validation,
    message: recognized ? error.code : fallback, ...(recognized && { validation_code: error.code }) };
}

export class AuthoritativeJournalStore implements AuthoritativeFactPort, SimulationBusinessPort {
  private business: BusinessCommitState;
  private readonly isolation: TailQuarantineJournalState;
  private recoveryPending: boolean;
  private readonly options: JournalWriterOptions;
  private readonly maxPending: number;
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private offset: number;
  private epoch: number;
  private boundary: DurableReceipt | null;
  private target: JournalTarget;
  private lastRecorded: JournalClockStamp | null = null;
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

  withLogRead<T>(operation: () => Promise<T>) { return this.options.retention?.withLogRead(operation) ?? operation(); }
  archivedLogs(id: string) { return this.options.retention?.archived(id) ?? []; }
  async maintainRetention(now = Date.now()): Promise<void> {
    const retention = this.options.retention;
    if (!retention || this.fault) return;
    const prepared = new Map<string, readonly FileReference[]>();
    for (const { task_id } of this.business.expiredTasks(now - retention.days * 86400000)) {
      try { prepared.set(task_id, await retention.captureArtifacts(this.peekVisionArtifacts(task_id))); }
      catch { process.emitWarning("到期任务的产物清单将在下次维护时重试 " + task_id); }
    }
    await this.enqueue(async () => {
      if (!this.boundary || this.recoveryPending || this.fault) return;
      try {
        const expired = this.business.expiredTasks(now - retention.days * 86400000).filter(task => prepared.has(task.task_id));
        if (expired.length) {
          const previous_segment_id = this.target.segment_id;
          const next = await retention.compact({ ...this.target, boundary: this.boundary, offset: this.offset }, expired, this.business.checkpoint(expired),
            expired.flatMap(task => prepared.get(task.task_id)!));
          const business = new BusinessCommitState(); business.restore(next.state);
          this.business = business; this.target = { handle: next.handle, segment_id: next.segment_id, generation: next.generation }; this.offset = 0;
          const result = await this.appendAt({ event_type: JournalEventType.SegmentPublished, correlation: {},
            payload: { previous_segment_id, generation_id: next.generation.generation_id } }, null, this.recordedAt());
          if (result.status !== WriteStatus.Durable) throw new Error("Retention boundary could not be recorded.");
        }
        await retention.retryCleanup();
      } catch {
        this.fail(JournalWriterPhase.Publication, JournalWriterErrorCode.SegmentPublicationFailed, WriteOutcome.Uncertain, null);
      }
    });
  }
  activeGeneration(): PublicationGeneration | undefined { return this.target.generation; }
  activeHandle(): FileHandle { return this.target.handle; }
  pendingWrites(): number { return this.pending; }
  unfinishedTaskIds(): string[] { return this.business.unfinishedTaskIds(); }
  canConnectForReconciliation(deviceId: string) { return this.business.canConnectForReconciliation(deviceId); }
  hasUnsettledDeviceWork(): boolean { return this.business.hasUnsettledDeviceWork(); }

  readTaskReceipt(purpose: RequestGetInput["purpose"], request_id: string) { return this.business.taskReceipts.find(purpose, request_id); }
  readPrunedTask(id: string) { return this.business.readPrunedTask(id); }
  peekTask(task_id: string) { return this.business.peekTask(task_id); }
  peekDevice(device_id: string) { return this.business.peekDevice(device_id); }
  calibrationAttempts() { return this.business.calibrationAttempts(); }
  syringeZero() { return this.business.syringeZero(); }
  xyHomeEvents(generation: string) { return this.business.xyHomeEvents(generation); }
  peekInventory(source_id: string) { return this.business.peekInventory(source_id); }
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
  private simulationActive(): boolean {
    return this.options.enable_simulation_commits === true && !this.recoveryPending;
  }
  private withOwnedBinding(session: TitrationVisionSession, binding_id: string, inactive: string, invalid: string,
    operation: (binding: VisionBinding) => CommitResult | Promise<CommitResult>): Promise<CommitResult> {
    return this.enqueue(async () => {
      if (this.fault) return this.fault;
      if (!this.simulationActive()) return this.rejected(inactive);
      const binding = ownedVisionBinding(session, binding_id);
      if (!binding || binding.service_instance_id !== this.options.service_instance_id) return this.rejected(invalid);
      return operation(binding);
    });
  }
  private visionEntities(task_id: string, device_id: string) {
    const task = this.business.peekTask(task_id), device = this.business.peekDevice(device_id);
    return task && device ? { task, device } : null;
  }
  private windowEntities(task_id: string, binding: VisionBinding) {
    const window = this.business.readLatestVisionWindow(task_id), entities = this.visionEntities(task_id, binding.device_id);
    if (!window || !entities || window.receipt.storage_epoch !== this.epoch) return null;
    return sameVisionScope(binding, window.commit.payload.binding) ? { window, ...entities } : null;
  }
  private durableReadiness(session: TitrationVisionSession, binding: VisionBinding) {
    const ready = currentVisionReady(session, binding.binding_id), saved = this.business.readLatestVisionReady(binding.task_id);
    if (!ready || !saved || saved.receipt.storage_epoch !== this.epoch || !sameValue(ready, saved.ready)) return null;
    return { saved, current: () => sameValue(ready, currentVisionReady(session, binding.binding_id)) };
  }
  private latestConnectedBinding(session: TitrationVisionSession, binding_id: string, binding: VisionBinding): boolean {
    const saved = this.business.readLatestVisionReady(binding.task_id);
    return saved !== null && saved.receipt.storage_epoch === this.epoch && sameVisionScope(binding, saved.ready.binding)
      && sameVisionScope(binding, connectedVisionBinding(session, binding_id));
  }
  private priorSegmentRequest(binding: VisionBinding, request: TitrationSegmentRequest): CommitResult | null {
    if (this.business.readTitrationRefill(request.request_id) !== null) return this.rejected("Request is already registered for refill.");
    const prior = this.business.readTitrationSegment(request.request_id); if (prior === null) return null;
    return sameValue(request, prior.reserve.commit.payload.request) && sameVisionScope(binding, prior.reserve.commit.payload.binding)
      ? { status: WriteStatus.AlreadyCommitted, commit_id: prior.reserve.commit.commit_id, receipt: prior.reserve.receipt }
      : this.rejected("Finite segment request already has different content or binding.");
  }
  readTitrationRefill(request_id: string) { return this.business.readTitrationRefill(request_id); }
  readTitrationSegment(request_id: string) { return this.business.readTitrationSegment(request_id); }
  async reserveTitrationSegment(session: TitrationVisionSession, binding_id: string, inputRequest: TitrationSegmentWriteInput): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return denied;
    const input = immutableCopy(inputRequest);
    return this.withOwnedBinding(session, binding_id, "Finite segments require an active simulation journal.",
      "Valid finite segment input and genuine binding are required.", async binding => {
      const prior = this.priorSegmentRequest(binding, input.request);
      if (prior !== null) return prior;
      if (!sameVisionScope(binding, connectedVisionBinding(session, binding_id))) return this.rejected("Current connected vision binding is required.");
      const state = this.windowEntities(input.request.task_id, binding);
      if (!state) return this.rejected("Current private window and entities are required.");
      const { task, device, window } = state;
      try {
        const reservation = TitrationSegmentReservation.create({ task, device, window, request: input.request, execution_identity: input.execution_identity, now_ms: input.now_ms });
        const generation = device.value.communication_generation; if (generation === null) return this.rejected("Finite segment communication generation is unavailable.");
        const draft = titrationSegmentEffectDraft(reservation.reservation, { ...input, window_commit_id: window.commit.commit_id, binding: window.commit.payload.binding, communication_generation: generation });
        const snapshot = snapshotBusinessCommit(draft, true);
        const guard = () => sameVisionScope(binding, connectedVisionBinding(session, binding_id));
        const result = await this.#appendSnapshot(snapshot, guard, () => sameVisionScope(binding, ownedVisionBinding(session, binding_id)));
      if (result.status === WriteStatus.Durable) this.#segmentGuards.set(reservation.unit.operation_id, guard);
      return result;
    } catch (error) { return this.rejected(error instanceof Error ? error.message : "Invalid finite segment reservation."); }
  });
}
  settleTitrationSegmentBatch(session: TitrationVisionSession, binding_id: string, input: TitrationSegmentBatchInput): Promise<TitrationSegmentBatchResult> {
    const failed = (failure: Exclude<WriteResult, { status: WriteStatus.Durable }>): TitrationSegmentBatchResult =>
      ({ status: failure.status, failure });
    const denied = this.admissionError();
    if (denied) return Promise.resolve(segmentFailure(SegmentValidationPhase.Boundary, denied).failure);
    return this.enqueue<TitrationSegmentBatchResult>(async () => this.executeSegmentBatch(session, binding_id, input, failed));
  }

  private async executeSegmentBatch(session: TitrationVisionSession, binding_id: string, input: TitrationSegmentBatchInput,
    failed: (failure: Exclude<WriteResult, { status: WriteStatus.Durable }>) => TitrationSegmentBatchResult): Promise<TitrationSegmentBatchResult> {
    const guard = await this.prepareBatchBoundary(session, binding_id, input);
    if ("failure" in guard) return guard.failure;
    const { binding, recorded_at, stamp, previous } = guard;
    const nextId = this.options.event_id ?? randomUUID;

    let cursor: JournalBoundary = previous;
    const encodedRecords: EncodedRecord[] = [];
    const encodeNext = (draft: unknown, event_id: string, sources?: EntityDeltaSources) => {
      const encoded = this.options.codec.encodeTrusted(draft, {
        record_seq: cursor.record_seq + 1, prev_record_hash: cursor.record_hash, event_id, recorded_at,
        service_instance_id: this.options.service_instance_id, segment_id: this.target.segment_id,
      }, sources);
      cursor = { record_seq: encoded.record.record_seq, record_hash: encoded.record.record_hash };
      encodedRecords.push(encoded);
      return { encoded, receipt: Object.freeze({ event_id: encoded.record.event_id, record_seq: encoded.record.record_seq,
        record_hash: encoded.record.record_hash, segment_id: encoded.record.segment_id, storage_epoch: this.epoch }) as DurableReceipt };
    };

    const obs = this.encodeBatchObservations(input, encodeNext, nextId);
    if ("failure" in obs) return obs.failure;

    const settled = this.prepareBatchSettle(obs, input, encodeNext, nextId);
    if ("failure" in settled) return settled.failure;

    const nextWin = this.prepareBatchNextWindow(session, binding_id, binding, input, settled.settleSnapshot, settled.settleEntry.receipt, encodeNext, nextId);
    if (nextWin && "failure" in nextWin) return nextWin.failure;

    const written = await this.writeEncodedBatch(encodedRecords);
    if (written.status !== WriteStatus.Durable) return failed(written);
    this.lastRecorded = stamp;

    this.business.rememberDurableFact(obs.originalPrepared.fact, obs.originalEntry.receipt, this.options.service_instance_id);
    if (obs.controlPrepared && obs.controlEntry) {
      this.business.rememberDurableFact(obs.controlPrepared.fact, obs.controlEntry.receipt, this.options.service_instance_id);
    }
    settled.preparedSettle.publish(settled.settleEntry.receipt);
    this.#completeSegmentGuard(settled.settleSnapshot);

    if (nextWin) {
      const preparedNext = this.business.prepareCalculated(nextWin.snapshot);
      if (preparedNext.status !== BusinessCommitPreparationStatus.Ready) {
        return failed(this.fail(JournalWriterPhase.Publication, JournalWriterErrorCode.SegmentPublicationFailed, WriteOutcome.Uncertain, nextWin.entry.receipt.event_id));
      }
      preparedNext.publish(nextWin.entry.receipt);
    }

    return { status: WriteStatus.Durable, settle_receipt: settled.settleEntry.receipt, next_window_receipt: nextWin?.entry.receipt ?? null };
  }

  private async prepareBatchBoundary(session: TitrationVisionSession, binding_id: string, input: TitrationSegmentBatchInput) {
    const err = (failure: Exclude<WriteResult, { status: WriteStatus.Durable }>) => segmentFailure(SegmentValidationPhase.Boundary, failure);
    if (this.fault) return err(this.fault);
    if (!this.simulationActive() || this.recoveryPending) return err(this.rejected("Finite segments require an active simulation journal."));
    if (this.isolation.pending > 0) return err(this.rejected("Tail isolation records are required before recovery."));
    const binding = ownedVisionBinding(session, binding_id);
    if (!binding || binding.service_instance_id !== this.options.service_instance_id) {
      return err(this.rejected("Valid finite segment input and genuine binding are required."));
    }
    const recorded_at = this.recordedAt(), clock = new Date(recorded_at);
    const stamp = { time: clock.getTime(), day: `${clock.getFullYear()}-${clock.getMonth()}-${clock.getDate()}`, offset: clock.getTimezoneOffset() };
    const rollover = this.rolloverBeforeAppend(stamp, recorded_at);
    if (rollover) {
      const publication = await rollover;
      if (publication.status !== WriteStatus.Durable) return err(publication);
      this.lastRecorded = stamp;
    }
    if (this.fault) return err(this.fault);
    const previous = this.boundary ?? { record_seq: 0, record_hash: GENESIS_HASH };
    const needed = 2 + (input.control ? 1 : 0) + (input.next_window ? 1 : 0);
    if (previous.record_seq > Number.MAX_SAFE_INTEGER - needed) {
      return err(this.fail(JournalWriterPhase.Sequence, JournalWriterErrorCode.RecordSeqExhausted, WriteOutcome.NotStarted, null));
    }
    return { binding, recorded_at, stamp, previous };
  }

  private encodeBatchObservations(input: TitrationSegmentBatchInput,
    encodeNext: (draft: unknown, event_id: string, sources?: EntityDeltaSources) => { encoded: EncodedRecord; receipt: DurableReceipt }, nextId: () => string) {
    const err = (failure: Exclude<WriteResult, { status: WriteStatus.Durable }>) => segmentFailure(SegmentValidationPhase.Observation, failure);
    const prepareFact = (item: TitrationSegmentBatchFact) => {
      const snapshot = this.options.codec.snapshotDraft(item.draft);
      const checked = validateSimulationFact(snapshot);
      return !checked.valid || !this.business.acceptsFact(checked.value) ? null : { snapshot, fact: checked.value, payload: item.payload };
    };
    try {
      const originalPrepared = prepareFact(input.original);
      const controlPrepared = input.control ? prepareFact(input.control) : undefined;
      if (!originalPrepared || (input.control && !controlPrepared)) return err(this.rejected("A withdrawn segment cannot have device facts."));
      return {
        originalPrepared, controlPrepared,
        originalEntry: encodeNext(originalPrepared.snapshot, nextId()),
        controlEntry: controlPrepared ? encodeNext(controlPrepared.snapshot, nextId()) : undefined,
      };
    } catch (error) {
      return err(segmentValidationError(error, "Invalid journal draft."));
    }
  }

  private prepareBatchSettle(obs: Exclude<ReturnType<AuthoritativeJournalStore["encodeBatchObservations"]>, { failure: TitrationSegmentBatchResult }>,
    input: TitrationSegmentBatchInput,
    encodeNext: (draft: unknown, event_id: string, sources?: EntityDeltaSources) => { encoded: EncodedRecord; receipt: DurableReceipt }, nextId: () => string) {
    const err = (failure: Exclude<WriteResult, { status: WriteStatus.Durable }>) => segmentFailure(SegmentValidationPhase.Settlement, failure);
    const savedOriginal: SavedPumpObservation = { receipt: obs.originalEntry.receipt, fact: { ...obs.originalPrepared.payload, event_id: obs.originalEntry.receipt.event_id } };
    const savedControl: SavedPumpObservation | undefined = obs.controlPrepared && obs.controlEntry
      ? { receipt: obs.controlEntry.receipt, fact: { ...obs.controlPrepared.payload, event_id: obs.controlEntry.receipt.event_id } } : undefined;
    const rollbacks: (() => void)[] = [];
    try {
      rollbacks.push(this.business.stageBatchFact(obs.originalPrepared.fact, obs.originalEntry.receipt, this.options.service_instance_id));
      if (obs.controlPrepared && obs.controlEntry) {
        rollbacks.push(this.business.stageBatchFact(obs.controlPrepared.fact, obs.controlEntry.receipt, this.options.service_instance_id));
      }
      const settleSnapshot = snapshotBusinessCommit(input.buildSettle({ original: savedOriginal, ...(savedControl ? { control: savedControl } : {}) }), true);
      const prepared = this.business.prepare(settleSnapshot);
      if (prepared.status !== BusinessCommitPreparationStatus.Ready) {
        return err(prepared.status === WriteStatus.AlreadyCommitted ? this.rejected("Finite segment settle already committed.") : prepared);
      }
      const settleEntry = encodeNext(prepared.record_draft, prepared.record_identity?.event_id ?? nextId(), this.business);
      return { settleSnapshot, preparedSettle: prepared, settleEntry };
    } catch (error) {
      return err(segmentValidationError(error, "Invalid segment settlement batch."));
    } finally {
      for (const rollback of rollbacks.reverse()) rollback();
    }
  }

  private prepareBatchNextWindow(session: TitrationVisionSession, binding_id: string, binding: VisionBinding, input: TitrationSegmentBatchInput,
    settleSnapshot: CommitSnapshot, settleReceipt: DurableReceipt,
    encodeNext: (draft: unknown, event_id: string, sources?: EntityDeltaSources) => { encoded: EncodedRecord; receipt: DurableReceipt }, nextId: () => string) {
    if (!input.next_window || (input.allow_next_window && !input.allow_next_window()) || !isTitrationSegmentSettle(settleSnapshot.draft)) return null;
    const settledDraft = settleSnapshot.draft, nextTask = settledDraft.changes[0].replacement, nextDevice = settledDraft.changes[1].replacement;
    const savedReserve = this.business.readTitrationSegment(settledDraft.payload.request.request_id)?.reserve;
    const windowId = input.next_window;
    if (!savedReserve || nextTask.value.status !== TaskStatus.Running || !this.latestConnectedBinding(session, binding_id, binding)
      || this.business.hasVisionEpoch(windowId.dose_epoch) || this.business.hasCommit(windowId.commit_id) || windowId.commit_id === settledDraft.commit_id) {
      return null;
    }
    try {
      const nextDraft = prepareNextVisionWindowCommit({ task: nextTask, device: nextDevice },
        { reserve: savedReserve, settle: { commit: settledDraft, receipt: settleReceipt } }, windowId);
      const snapshot = snapshotBusinessCommit(nextDraft, true);
      if (this.business.hasSettlementKey(snapshot.draft.settlement_keys[0]!)) return null;
      const overlaySources: EntityDeltaSources = {
        peekTask: id => id === nextTask.entity_id ? nextTask : this.business.peekTask(id),
        peekDevice: id => id === nextDevice.entity_id ? nextDevice : this.business.peekDevice(id),
      };
      const { event_type, correlation, payload, commit_id, input_event_ids, settlement_keys, changes } = snapshot.draft;
      return { snapshot, entry: encodeNext({ event_type, correlation, payload: { ...payload, commit_id, input_event_ids, settlement_keys, changes } }, nextId(), overlaySources) };
    } catch (error) {
      if (error instanceof TitrationSegmentError) return null;
      return segmentFailure(SegmentValidationPhase.NextWindow, segmentValidationError(error, "Invalid next window batch."));
    }
  }
  settleNotSentTitrationSegment(session: TitrationVisionSession, binding_id: string, build: () => SimulationTitrationSegmentDraft): Promise<CommitResult> {
    return this.withOwnedBinding(session, binding_id, "Finite segments require an active simulation journal.",
      "Original binding required for unsent segment settlement.", async binding => {
        try {
          const draft = build();
          if (!isTitrationSegmentNotSent(draft) || !sameVisionScope(binding, draft.payload.binding)) return this.rejected("An unsent segment from the original binding is required.");
          const reader = draft.changes[0].replacement.value.pause?.reason === PauseReason.DeviceNotReady ? ownedVisionBinding : connectedVisionBinding;
          return this.#appendSnapshot(snapshotBusinessCommit(draft, true), () => sameVisionScope(binding, reader(session, binding_id)),
            undefined, snapshot => this.business.prepare(snapshot));
        } catch (error) { return this.rejected(error instanceof Error ? error.message : "Invalid unsent segment settlement."); }
      });
  }
  startTitrationRefill(session: TitrationVisionSession, binding_id: string, inputRequest: TitrationRefillWriteInput): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    const input = immutableCopy(inputRequest);
    return this.withOwnedBinding(session, binding_id, "Refill requests require an active simulation journal.",
      "Valid refill identity and genuine binding are required.", async binding => {
      const prior = this.business.readTitrationRefill(input.request.request_id);
      if (prior !== null) return sameValue(input.request, prior.commit.payload.request) && sameVisionScope(binding, prior.commit.payload.binding)
        ? { status: WriteStatus.AlreadyCommitted, commit_id: prior.commit.commit_id, receipt: prior.receipt } : this.rejected("Refill request has different content or binding.");
      if (this.business.readTitrationSegment(input.request.request_id) !== null) return this.rejected("Request is already registered as a finite segment.");
      return this.prepareRefill(session, binding_id, input, binding);
    });
  }
  private prepareRefill(session: TitrationVisionSession, binding_id: string, input: TitrationRefillWriteInput, binding: VisionBinding): Promise<CommitResult> {
    if (!sameVisionScope(binding, connectedVisionBinding(session, binding_id))) return Promise.resolve(this.rejected("Current connected vision binding is required."));
    const state = this.windowEntities(input.request.task_id, binding);
    if (!state) return Promise.resolve(this.rejected("Current private window and entities are required for refill."));
    const { task, device, window } = state;
    try {
      const inventories = task.value.snapshot.sources.map(source => this.business.peekInventory(source.source_id)).filter(value => value !== null);
      const draft = prepareTitrationRefillCommit({ task, device, inventories, window, request: input.request, now_ms: input.now_ms }, input), snapshot = snapshotBusinessCommit(draft, true);
      return this.#appendSnapshot(snapshot, () => sameVisionScope(binding, connectedVisionBinding(session, binding_id)), () => sameVisionScope(binding, ownedVisionBinding(session, binding_id)));
    } catch (error) { return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid refill request.")); }
  }
  readVisionReady(binding_id: string) { return this.business.readVisionReady(binding_id); }
  readLatestVisionReady(task_id: string) { return this.business.readLatestVisionReady(task_id); }
  readVisionWindow(commit_id: string) { return this.business.readVisionWindow(commit_id); }
  readLatestVisionWindow(task_id: string) { return this.business.readLatestVisionWindow(task_id); }
  openVisionWindow(session: TitrationVisionSession, binding_id: string, inputRequest: VisionWindowIdentity): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    const identity = immutableCopy(inputRequest);
    return this.withOwnedBinding(session, binding_id, "Vision windows require an active simulation journal.",
      "Valid vision window identity and genuine session are required.", async binding => {
      const prior = this.business.readVisionWindow(identity.commit_id);
      if (prior !== null) {
        const draft = prior.commit, expected = { commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, dose_epoch: draft.payload.dose_epoch, now_ms: draft.payload.now_ms };
        return draft.payload.operation === VisionContextOperation.OpenWindow && sameValue(identity, expected) && sameVisionScope(binding, draft.payload.binding)
          ? { status: WriteStatus.AlreadyCommitted, commit_id: draft.commit_id, receipt: prior.receipt }
          : this.rejected("Vision window commit identity already has different content.");
      }
      const readiness = this.durableReadiness(session, binding);
      if (!readiness) return this.rejected("Current vision readiness and latest durable fact must match.");
      const task = this.business.peekTask(binding.task_id), device = this.business.peekDevice(binding.device_id);
      if (task === null || device === null) return this.rejected("Vision window entities are unavailable.");
      try {
        const draft = prepareVisionWindowCommit({ task, device }, readiness.saved, identity), snapshot = snapshotBusinessCommit(draft, true);
        return this.#appendSnapshot(snapshot, readiness.current);
      } catch (error) { return this.rejected(error instanceof Error ? error.message : "Invalid vision window."); }
    });
  }

  reviseAndResumeTitration(session: TitrationVisionSession, binding_id: string, inputRequest: TitrationBudgetRevisionInput,
    identityRequest: AtomicBudgetRevisionIdentity, authorize: () => boolean): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    const input = immutableCopy(inputRequest);
    const identity = immutableCopy(identityRequest);
    return this.enqueue<CommitResult>(async () => {
      if (this.fault) return this.fault;
      if (!this.simulationActive() || !authorize())
        return this.rejected("Atomic revision requires an active authorized simulation journal.");
      const ready = currentVisionReady(session, binding_id);
      if (!ready || ready.binding.service_instance_id !== this.options.service_instance_id || ready.binding.task_id !== input.task_id)
        return this.rejected("Current vision readiness is required for atomic revision.");
      const entities = this.visionEntities(input.task_id, ready.binding.device_id);
      if (!entities) return this.rejected("Budget revision entities are unavailable.");
      try {
        const snapshot = snapshotBusinessCommit(prepareAtomicBudgetRevision(entities, input, identity, ready), true);
        return this.#appendSnapshot(snapshot, () => authorize() && sameValue(ready, currentVisionReady(session, binding_id)));
      } catch (error) { return this.rejected(error instanceof Error ? error.message : "Invalid atomic revision."); }
    });
  }

  resumeTitrationWindow(session: TitrationVisionSession, binding_id: string, inputRequest: ResumeVisionWindowIdentity, authorize: () => boolean): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    const identity = immutableCopy(inputRequest);
    return this.withOwnedBinding(session, binding_id, "Resume requires an active simulation journal.",
      "Valid resume identity and genuine session required.", async binding => {
      const prior = this.business.readVisionWindow(identity.commit_id);
      if (prior !== null) {
        const { commit: draft, receipt } = prior;
        return isResumeVisionWindow(draft) && sameValue(identity, savedResumeWindowIdentity(draft)) && sameVisionScope(binding, draft.payload.binding)
          ? { status: WriteStatus.AlreadyCommitted, commit_id: draft.commit_id, receipt }
          : this.rejected("Resume window commit identity already has different content.");
      }
      const readiness = this.durableReadiness(session, binding);
      const task = this.business.peekTask(binding.task_id), device = this.business.peekDevice(binding.device_id);
      if (!readiness || !task || !device)
        return this.rejected("Current entities and durable readiness are required to resume.");
      try {
        const snapshot = snapshotBusinessCommit(prepareTitrationResumeWindow({ task, device }, readiness.saved, identity), true);
        return this.#appendSnapshot(snapshot, () => authorize() && readiness.current());
      } catch (error) { return this.rejected(error instanceof Error ? error.message : "Invalid resume window."); }
    });
  }

  openNextVisionWindow(session: TitrationVisionSession, binding_id: string, segment_request_id: string, inputRequest: VisionWindowIdentity): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    const identity = immutableCopy(inputRequest);
    return this.withOwnedBinding(session, binding_id, "Next vision windows require an active simulation journal.",
      "Valid next window identity and genuine session are required.", async binding => {
      const prior = this.business.readVisionWindow(identity.commit_id);
      if (prior !== null) {
        const draft = prior.commit, expected = { commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, dose_epoch: draft.payload.dose_epoch, now_ms: draft.payload.now_ms };
        return draft.payload.operation === VisionContextOperation.NextWindow && draft.payload.segment_request_id === segment_request_id
          && sameValue(identity, expected) && sameVisionScope(binding, draft.payload.binding)
          ? { status: WriteStatus.AlreadyCommitted, commit_id: draft.commit_id, receipt: prior.receipt } : this.rejected("Next window commit has different content.");
      }
      return this.prepareNextWindow(session, binding_id, segment_request_id, identity, binding);
    });
  }
  private prepareNextWindow(session: TitrationVisionSession, binding_id: string, segment_request_id: string, identity: VisionWindowIdentity, binding: VisionBinding): Promise<CommitResult> {
    const connected = () => this.latestConnectedBinding(session, binding_id, binding);
    if (!connected()) return Promise.resolve(this.rejected("Current connected vision binding is required."));
    const saved = this.business.readTitrationSegment(segment_request_id), task = this.business.peekTask(binding.task_id), device = this.business.peekDevice(binding.device_id);
    if (!saved?.settle || !task || !device || saved.settle.receipt.storage_epoch !== this.epoch
      || !sameVisionScope(binding, saved.settle.commit.payload.binding)) return Promise.resolve(this.rejected("Current complete private segment and entities are required."));
    try {
      const draft = prepareNextVisionWindowCommit({ task, device }, saved, identity), snapshot = snapshotBusinessCommit(draft, true);
      return this.#appendSnapshot(snapshot, connected);
    } catch (error) { return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid next vision window.")); }
  }

  openRefillVisionWindow(session: TitrationVisionSession, binding_id: string, refill_request_id: string, valve_operation_id: string,
    inputRequest: VisionWindowIdentity): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    const identity = immutableCopy(inputRequest);
    return this.withOwnedBinding(session, binding_id, "Refill vision windows require an active simulation journal.",
      "Valid refill window identity and genuine session are required.", async binding => {
      const prior = this.business.readVisionWindow(identity.commit_id);
      if (prior !== null) {
        const { commit: draft } = prior, expected = { commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, dose_epoch: draft.payload.dose_epoch, now_ms: draft.payload.now_ms };
        return draft.payload.operation === VisionContextOperation.RefillWindow && draft.payload.refill_request_id === refill_request_id
          && draft.payload.valve_operation_id === valve_operation_id && sameValue(identity, expected) && sameVisionScope(binding, draft.payload.binding)
          ? { status: WriteStatus.AlreadyCommitted, commit_id: draft.commit_id, receipt: prior.receipt } : this.rejected("Refill window commit has different content.");
      }
      const connected = () => this.latestConnectedBinding(session, binding_id, binding);
      return this.prepareRefillWindow(binding, connected, refill_request_id, valve_operation_id, identity);
    });
  }

  private prepareRefillWindow(binding: VisionBinding, connected: () => boolean, refill_request_id: string, valve_operation_id: string,
    identity: VisionWindowIdentity): Promise<CommitResult> {
    if (!connected()) return Promise.resolve(this.rejected("Current connected vision binding is required."));
    const basis = this.business.readRefillWindowBasis(refill_request_id, valve_operation_id);
    const task = this.business.peekTask(binding.task_id), device = this.business.peekDevice(binding.device_id);
    if (!basis || !task || !device || basis.refill.receipt.storage_epoch !== this.epoch
      || basis.valve.receipt.storage_epoch !== this.epoch || !sameVisionScope(binding, basis.refill.commit.payload.binding))
      return Promise.resolve(this.rejected("Current private refill, valve settlement and entities are required."));
    try {
      const snapshot = snapshotBusinessCommit(prepareRefillVisionWindowCommit({ task, device }, basis.refill, basis.valve, identity), true);
      return this.#appendSnapshot(snapshot, connected);
    } catch (error) { return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid refill vision window.")); }
  }

  resolveTitrationFinalReview(session: TitrationVisionSession, binding_id: string, start_event_id: string,
    inputRequest: FinalReviewResolutionInput): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    const input = immutableCopy(inputRequest);
    return this.enqueue<CommitResult>(async () => {
      if (this.fault) return this.fault;
      const requester = connectedVisionBinding(session, binding_id);
      if (!requester || input.outcome === FinalReviewOutcome.Timeout)
        return this.rejected("Vision conclusions require a connected review binding.");
      const prior = this.business.lookupTitrationRequest(input.commit_id,
        TitrationLifecycleOperation.ResolveFinalReview, input.operation_id, { ...input, start_event_id }, requester);
      if (prior) return prior;
      const context = this.currentFinalReview(session, binding_id, start_event_id);
      if (!context) return this.rejected("Current durable final review, connected binding and active simulation journal required.");
      const { task, saved, connected } = context;
      try {
        const snapshot = snapshotBusinessCommit(prepareFinalReviewResolution(task, saved, input), true);
        return this.#appendSnapshot(snapshot, connected);
      } catch (error) { return this.rejected(error instanceof Error ? error.message : "Invalid final review resolution."); }
    });
  }

  private currentFinalReview(session: TitrationVisionSession, binding_id: string, event_id: string) {
    const saved = this.business.readFinalReview(event_id);
    if (!this.simulationActive() || !saved || saved.receipt.storage_epoch !== this.epoch) return null;
    const binding = saved.commit.payload.binding, task = this.business.peekTask(binding.task_id);
    const connected = () => this.latestConnectedBinding(session, binding_id, binding);
    return task && connected() ? { task, saved, connected } : null;
  }

  timeoutTitrationFinalReview(start_event_id: string, inputRequest: Omit<FinalReviewResolutionInput, "outcome">): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    const input = immutableCopy(inputRequest);
    return this.enqueue<CommitResult>(async () => {
      if (this.fault) return this.fault;
      const prior = this.business.lookupTitrationRequest(input.commit_id,
        TitrationLifecycleOperation.ResolveFinalReview, input.operation_id, { ...input, start_event_id, outcome: FinalReviewOutcome.Timeout });
      if (prior) return prior;
      const saved = this.business.readFinalReview(start_event_id);
      if (saved === null || this.recoveryPending) return this.rejected("Current durable final review required.");
      const task = this.business.peekTask(saved.commit.payload.binding.task_id);
      if (task === null) return this.rejected("Final review task is unavailable.");
      try { return this.#appendSnapshot(snapshotBusinessCommit(prepareFinalReviewResolution(task, saved, { ...input, outcome: FinalReviewOutcome.Timeout }), true)); }
      catch (error) { return this.rejected(error instanceof Error ? error.message : "Invalid final review timeout."); }
    });
  }

  async saveTitrationVisionControl(session: TitrationVisionSession, binding_id: string, inputRequest: TitrationVisionControlInput): Promise<SavedVisionControl | null> {
    if (this.admissionError()) return null;
    const input = immutableCopy(inputRequest);
    return this.enqueue<SavedVisionControl | null>(async () => {
      if (this.fault) return null;
      const binding = connectedVisionBinding(session, binding_id);
      if (!binding || !this.simulationActive()) return null;
      const connected = () => this.latestConnectedBinding(session, binding_id, binding);
      if (!connected()) return null;
      const state = this.windowEntities(binding.task_id, binding);
      if (!state) return null;
      const { task, device, window } = state;
      try {
        const draft = recordTitrationVisionControl(task, device, window, input);
        if (!draft) return null;
        const committed = await this.#appendSnapshot(snapshotBusinessCommit(draft, true), connected);
        return committed.status === WriteStatus.Durable
          ? { event_id: committed.receipt.event_id, progress_seq: draft.changes[0].replacement.value.progress_seq } : null;
      } catch { return null; }
    });
  }

  checkTitrationResidue(endpoint_event_id: string, identityRequest: TitrationResidueIdentity): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    const identity = immutableCopy(identityRequest);
    return this.enqueue<CommitResult>(async () => {
      if (this.fault) return this.fault;
      const prior = this.business.lookupTitrationRequest(identity.commit_id,
        TitrationLifecycleOperation.CheckResidue, identity.operation_id, { ...identity, endpoint_event_id });
      if (prior) return prior;
      const saved = this.business.readTitrationEndpoint(endpoint_event_id);
      if (saved === null || this.recoveryPending) return this.rejected("Current confirmed titration endpoint required.");
      const binding = saved.commit.payload.binding;
      const task = this.business.peekTask(binding.task_id), device = this.business.peekDevice(binding.device_id);
      if (!task || !device) return this.rejected("Titration residue entities are unavailable.");
      try { return this.#appendSnapshot(snapshotBusinessCommit(prepareTitrationResidue({ task, device }, saved, identity), true)); }
      catch (error) { return this.rejected(error instanceof Error ? error.message : "Invalid titration residue check."); }
    });
  }

  completeTitration(endpoint_event_id: string, identityRequest: TitrationCompletionIdentity): Promise<CommitResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    const identity = immutableCopy(identityRequest);
    return this.enqueue<CommitResult>(async () => {
      if (this.fault) return this.fault;
      const prior = this.business.lookupTitrationRequest(identity.commit_id,
        TitrationLifecycleOperation.Complete, identity.operation_id, { ...identity, endpoint_event_id });
      if (prior) return prior;
      const endpoint = this.business.readTitrationEndpoint(endpoint_event_id);
      if (endpoint === null || this.recoveryPending) return this.rejected("Current confirmed titration endpoint required.");
      const { task_id, device_id } = endpoint.commit.payload.binding;
      const task = this.business.peekTask(task_id), device = this.business.peekDevice(device_id), lift = this.business.readPositionAnchor(task_id);
      if (!task || !device || !lift) return this.rejected("Completed titration lift required.");
      try { return this.#appendSnapshot(snapshotBusinessCommit(completeTitration({ task, device }, endpoint, lift, identity), true)); }
      catch (error) { return this.rejected(error instanceof Error ? error.message : "Invalid titration completion."); }
    });
  }

  recordVisionReady(session: TitrationVisionSession, binding_id: string): Promise<WriteResult> {
    const denied = this.admissionError(); if (denied) return Promise.resolve(denied);
    if (!this.simulationActive()) return Promise.resolve(this.rejected("Vision observations require an active simulation journal."));
    const ready = currentVisionReady(session, binding_id);
    if (ready === null) return Promise.resolve(this.rejected("Current trusted vision readiness is required."));
    return this.enqueue(async () => {
      if (this.fault) return this.fault;
      const remainsReady = () => sameValue(ready, currentVisionReady(session, binding_id));
      if (this.recoveryPending || !remainsReady()) return this.rejected("Vision readiness changed before recording.");
      const prepared = this.business.prepareVisionReady(ready, this.options.service_instance_id);
      if (prepared.status !== VisionObservationPreparationStatus.Prepared) return prepared;
      const result = await this.append(prepared.draft, null, undefined, remainsReady);
      if (result.status === WriteStatus.Durable) prepared.publish(result.receipt);
      return result;
    });
  }

  peekVisionArtifacts(task: string) { return this.business.visionArtifacts.read(task); }
  peekVisionArtifact(id: string) { return this.business.visionArtifacts.get(id); }
  async recordVisionArtifact(binding: VisionBinding, request_id: string, report: VisionArtifactReport, current: () => boolean, verify: () => Promise<boolean>) {
    if (this.admissionError() || !current() || binding.service_instance_id !== this.options.service_instance_id || !matchesResultScope(binding, report)) return;
    const { artifact } = report;
    const saved = this.business.visionArtifacts.find(binding.service_instance_id, request_id);
    if (!saved && (!this.business.acceptsVisionArtifact(binding, artifact) || !await verify())) return;
    return this.enqueue(async () => {
      if (this.fault || this.recoveryPending || !current()) return;
      const previous = this.business.visionArtifacts.find(binding.service_instance_id, request_id);
      if (previous) return sameVisionScope(previous.binding, binding) && sameValue(previous.artifact, artifact)
        ? { event_id: previous.event_id, artifact_id: artifact.artifact_id } : undefined;
      if (saved || !this.business.acceptsVisionArtifact(binding, artifact)) return;
      const { task_id, action_id, vision_session_id } = binding, recorded_at = this.recordedAt();
      const payload = { binding, artifact };
      const result = await this.append({ event_type: JournalEventType.VisionArtifactCommitted, correlation: { request_id, task_id, action_id, vision_session_id }, payload },
        null, recorded_at, current);
      if (result.status !== WriteStatus.Durable) return;
      const { event_id } = result.receipt;
      this.business.visionArtifacts.publish({ ...payload, request_id, event_id, recorded_at });
      return { event_id, artifact_id: artifact.artifact_id };
    });
  }

  peekVisionResults(task_id: string) { return this.business.visionResults.read(task_id); }
  async recordVisionResult(binding: VisionBinding, request_id: string, report: VisionResultReport, current: () => boolean) {
    if (this.admissionError() || binding.service_instance_id !== this.options.service_instance_id || !matchesResultScope(binding, report)) return;
    return this.enqueue(async () => {
      if (this.fault || this.recoveryPending || !current()) return;
      const saved = this.business.visionResults.find(binding.service_instance_id, request_id);
      if (saved) return sameVisionScope(saved.binding, binding) && saved.progress_seq === report.progress_seq && sameValue(saved.result, report.result)
        ? { event_id: saved.event_id, progress_seq: saved.progress_seq } : undefined;
      const payload = this.business.prepareVisionResult(binding, report.progress_seq, report.result);
      if (!payload) return;
      const { task_id, action_id, vision_session_id } = binding, recorded_at = this.recordedAt();
      const result = await this.append({ event_type: JournalEventType.VisionResultCommitted, correlation: { request_id, task_id, action_id, vision_session_id }, payload },
        null, recorded_at, current);
      if (result.status !== WriteStatus.Durable) return;
      const { event_id } = result.receipt;
      this.business.visionResults.publish({ ...payload, request_id, recorded_at, event_id });
      return { event_id, progress_seq: payload.progress_seq };
    });
  }

  recordVisionProject(draft: VisionProjectCommitDraft, authorized: () => boolean): Promise<WriteResult> {
    const denied = this.admissionError();
    if (denied) return Promise.resolve(denied);
    const checked = validateVisionProjectDraft(structuredClone(draft));
    if (!checked.valid || this.options.enable_simulation_commits !== true) return Promise.resolve(this.rejected("Invalid project creation draft."));
    return this.enqueue(async () => {
      if (this.fault) return this.fault;
      const payload = checked.value.payload, { project } = payload, parent = "parent" in payload ? payload.parent : undefined;
      if (this.recoveryPending || !authorized() || !this.business.visionProjects.accepts(project, parent)) {
        return this.rejected("项目版本或写入前提已改变。");
      }
      const result = await this.append(checked.value, null, undefined, authorized);
      if (result.status === WriteStatus.Durable) this.business.visionProjects.publish(project, parent);
      return result;
    });
  }

  calibrationReviews() { return this.business.calibrationReviews(); }
  recordCalibrationEvidence(evidence: CalibrationEvidence) {
    const fixed = createValidator(CalibrationEvidenceSchema)(structuredClone(evidence));
    if (!fixed.valid) return Promise.resolve(this.rejected("校准处置记录无效。"));
    const denied = this.admissionError();
    if (denied) return Promise.resolve(denied);
    return this.enqueue(async () => {
      if (this.fault) return this.fault;
      const item = fixed.value;
      let publish;
      try { publish = this.business.prepareCalibrationEvidence(item); } catch { return this.rejected("校准处置版本已变化。"); }
      if (this.recoveryPending) return this.rejected("日志恢复尚未完成。");
      const result = await this.append({ event_type: JournalEventType.CalibrationReviewed,
        correlation: { purpose: ClientPurpose.Management, request_id: item.request_id }, payload: item }, null);
      if (result.status === WriteStatus.Durable) publish();
      return result;
    });
  }
  readLabExport(id: string) { return this.business.readLabExport(id); }
  recordLabExport(draft: LabExportDraft, authorized: () => boolean): Promise<WriteResult> {
    const denied = this.admissionError();
    if (denied) return Promise.resolve(denied);
    const checked = validateLabExport(structuredClone(draft));
    if (!checked.valid) return Promise.resolve(this.rejected("Invalid lab export."));
    return this.enqueue(async () => {
      if (this.fault) return this.fault;
      if (this.recoveryPending || !authorized() || this.readLabExport(checked.value.payload.export_id)) return this.rejected("Lab export preconditions changed.");
      const result = await this.append(checked.value, null, undefined, authorized);
      if (result.status === WriteStatus.Durable) this.business.registerLabExport(checked.value.payload);
      return result;
    });
  }

  readLabCatalog() { return this.business.labCatalog; }
  get inventoryRevision() { return this.business.inventoryRevision; }
  unsettledInventoryIds() { return this.business.unsettledInventoryIds(); }

  recordLabChanges(draft: LabCommitDraft, authorized: () => boolean): Promise<WriteResult> {
    const denied = this.admissionError();
    if (denied) return Promise.resolve(denied);
    const checked = validateLabCommit(structuredClone(draft));
    if (!checked.valid) return Promise.resolve(this.rejected("Invalid catalog change group."));
    return this.enqueue(async () => {
      if (this.fault) return this.fault;
      if (this.recoveryPending || !authorized()) return this.rejected("Catalog edit preconditions changed.");
      let publish;
      try { publish = this.business.prepareLabCommit(checked.value.payload); }
      catch { return this.rejected("Invalid catalog version transition."); }
      const result = await this.appendLabGroup(checked.value, authorized);
      if (result.status === WriteStatus.Durable) publish();
      return result;
    });
  }

  private async appendLabGroup(draft: LabCommitDraft, authorized: () => boolean): Promise<WriteResult> {
    const records = labCommitRecords(draft), stamp = this.recordedAt();
    let first;
    try { first = records.next(); }
    catch { return this.rejected("Invalid catalog JSON."); }
    let result = await this.append(first.value, null, stamp, authorized);
    for (const record of records) {
      if (result.status !== WriteStatus.Durable) return result;
      result = await this.append(record, null, stamp, authorized);
    }
    return result;
  }

  matchesVisionProjectBaseline(projects: readonly VisionProjectSnapshot[]) {
    return this.business.visionProjects.matchesBaseline(projects);
  }
  latestVisionProject(id: string) { return this.business.visionProjects.latestVersion(id); }
  readVisionProjects() { return this.business.visionProjects.read(); }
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
      const publish = this.business.prepareReconciliation(input, this.options.service_instance_id);
      if (!publish) {
        return { status: WriteStatus.Rejected, code: WriteRejectionCode.VersionConflict, message: "Published reconciliation case changed." };
      }
      const recorded_at = this.recordedAt();
      const result = await this.append(checked.value, null, recorded_at, authorized);
      if (result.status === WriteStatus.Durable) {
        publish(result.receipt, recorded_at);
      }
      return result;
    });
  }

  recordTailQuarantine(evidence_id: string): Promise<WriteResult> {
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

  recordHeartbeat(draft: { event_type: JournalEventType.HeartbeatWindow; payload: HeartbeatWindow } | { event_type: JournalEventType.HeartbeatFailure; payload: HeartbeatFailure }): Promise<WriteResult> {
    const denied = this.admissionError();
    if (denied || this.recoveryPending) return Promise.resolve(denied ?? this.rejected("Recovery pending."));
    if (draft.event_type !== JournalEventType.HeartbeatWindow && draft.event_type !== JournalEventType.HeartbeatFailure) return Promise.resolve(this.rejected("Invalid heartbeat event."));
    const row = structuredClone({ ...draft, correlation: {} });
    return this.enqueue(() => this.append(row));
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

  commitRecovery(inputRequest: RecoveryCommitRequest): Promise<CommitResult> {
    const denied = this.admissionError();
    if (denied) return Promise.resolve(denied);
    const input = immutableCopy(inputRequest);
    return this.enqueue<CommitResult>(async () => {
      if (this.fault) return this.fault;
      if (!this.recoveryPending) return this.rejected("A recovery session is required.");
      try {
        return this.#appendSnapshot(snapshotBusinessCommit(this.business.recoveryCommit(input, this.boundary ?? { record_seq: 0, record_hash: GENESIS_HASH }), true));
      } catch (cause) { return this.rejected(cause instanceof Error ? cause.message : "Invalid recovery request."); }
    });
  }

  commit(draft: BusinessCommitDraft<SimulationBusinessEntity, SimulationBusinessPayload>, authorizeWrite?: () => boolean): Promise<CommitResult> {
    const denied = this.admissionError();
    if (denied) return Promise.resolve(denied);
    const simulation = this.options.enable_simulation_commits === true;
    if (!simulation && this.options.enable_local_task_commits !== true) return Promise.resolve(this.rejected("Business commits are disabled."));
    let snapshot: CommitSnapshot;
    try {
      snapshot = snapshotBusinessCommit(draft, simulation);
      if (snapshot.draft.event_type === JournalEventType.TaskAccepted) {
        const fixed = ValidatedTaskDefinition.fromPublishedView(draft.changes[0]!.replacement);
        if (fixed) snapshot = { ...snapshot, accepted_definition: fixed };
      }
    } catch (error) {
      return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid business commit."));
    }
    return this.#commitSnapshot(snapshot, undefined, authorizeWrite);
  }

  #priorSegment(snapshot: CommitSnapshot, ownerGuard: (() => boolean) | undefined): CommitResult | null {
    const draft = snapshot.draft; if (!isTitrationSegmentReserve(draft)) return null;
    const prior = this.business.readTitrationSegment(draft.payload.request.request_id); if (!prior) return null;
    if (ownerGuard === undefined || !ownerGuard() || !sameValue(draft.payload.request, prior.reserve.commit.payload.request)
      || !sameValue(draft.payload.binding, prior.reserve.commit.payload.binding)) return this.rejected("Finite segment request has different content or original binding.");
    return { status: WriteStatus.AlreadyCommitted, commit_id: prior.reserve.commit.commit_id, receipt: prior.reserve.receipt };
  }
  #priorRefill(snapshot: CommitSnapshot, ownerGuard: (() => boolean) | undefined): CommitResult | null {
    const draft = snapshot.draft; if (!isTitrationRefill(draft)) return null;
    const prior = this.business.readTitrationRefill(draft.payload.request.request_id); if (!prior) return null;
    if (ownerGuard === undefined || !ownerGuard() || !sameValue(draft.payload.request, prior.commit.payload.request)
      || !sameValue(draft.payload.binding, prior.commit.payload.binding)) return this.rejected("Refill request has different content or original binding.");
    return { status: WriteStatus.AlreadyCommitted, commit_id: prior.commit.commit_id, receipt: prior.receipt };
  }
  #commitSnapshot(snapshot: CommitSnapshot, visionGuard?: () => boolean, authorizeWrite?: () => boolean): Promise<CommitResult> {
    return this.enqueue(() => this.#appendSnapshot(snapshot, visionGuard, undefined, draft => this.business.prepare(draft), authorizeWrite));
  }

  #snapshotAdmission(snapshot: CommitSnapshot, visionGuard?: () => boolean, ownerGuard?: () => boolean): CommitResult | null {
    const payload = snapshot.draft.payload;
    if ("service_instance_id" in payload && payload.service_instance_id !== this.options.service_instance_id) {
      return this.rejected("Commit belongs to another service instance.");
    }
    if (requiresVisionGuard(snapshot) && visionGuard === undefined)
      return this.rejected("Vision windows and finite reservations require their dedicated live-session entry.");
    return this.fault ?? this.#priorOrDisconnected(snapshot, visionGuard, ownerGuard);
  }

  #priorOrDisconnected(snapshot: CommitSnapshot, visionGuard?: () => boolean, ownerGuard?: () => boolean): CommitResult | null {
    const historical = this.#priorSegment(snapshot, ownerGuard) ?? this.#priorRefill(snapshot, ownerGuard); if (historical) return historical;
    if (visionGuard !== undefined && !visionGuard()) {
      const prior = this.business.lookupPriorCommit(snapshot);
      return prior?.status === WriteStatus.AlreadyCommitted ? prior : this.rejected("Vision readiness changed before window preparation.");
    }
    return null;
  }

  async #appendSnapshot(snapshot: CommitSnapshot, visionGuard?: () => boolean, ownerGuard?: () => boolean,
    prepare = (candidate: CommitSnapshot) => this.business.prepareCalculated(candidate), authorizeWrite?: () => boolean): Promise<CommitResult> {
    const denied = this.#snapshotAdmission(snapshot, visionGuard, ownerGuard);
    if (denied) return denied;
    const prepared = prepare(snapshot);
    if (prepared.status !== BusinessCommitPreparationStatus.Ready) return prepared;
    if (this.recoveryPending && snapshot.draft.event_type !== JournalEventType.RecoveryCommitted) return this.rejected("A recovery commit is required before business writes.");
    if (this.isolation.pending > 0) return this.rejected("Tail isolation records are required before recovery.");
    const mayAppend = () => visionGuard?.() !== false && authorizeWrite?.() !== false;
    const result = await this.append(prepared.record_draft, prepared.record_identity, undefined, mayAppend);
    if (result.status === WriteStatus.Durable) {
      prepared.publish(result.receipt);
      this.business.taskReceipts.remember(snapshot.draft, this.options.service_instance_id);
      this.#completeSegmentGuard(snapshot);
      this.recoveryPending = false;
    }
    return result;
  }

  #completeSegmentGuard(snapshot: CommitSnapshot): void {
    const draft = snapshot.draft;
    if (isTitrationSegmentEffect(draft) && draft.payload.phase === EffectCommitPhase.Settle) this.#segmentGuards.delete(draft.correlation.operation_id);
  }
  private admissionError(): Exclude<WriteResult, { status: WriteStatus.Durable }> | null {
    if (this.fault) return this.fault;
    return this.pending >= this.maxPending ? this.rejected("Journal pending limit exceeded.") : null;
  }

  private enqueue<R>(operation: () => Promise<R>): Promise<R> {
    this.pending += 1;
    const result = this.tail.then(operation);
    this.tail = result.then(() => { this.pending -= 1; }, () => { this.pending -= 1; });
    return result;
  }

  private recordedAt(): string { return this.options.recorded_at?.() ?? new Date().toISOString(); }

  private rolloverBeforeAppend(stamp: JournalClockStamp, recorded_at: string): Promise<WriteResult> | null {
    const { lastRecorded: previous, boundary } = this;
    if (this.options.rollover && !this.recoveryPending && boundary && previous && Number.isFinite(stamp.time)
      && (stamp.time < previous.time || stamp.day !== previous.day || stamp.offset !== previous.offset)) {
      return this.rollover(this.options.rollover, boundary, recorded_at);
    }
    return null;
  }

  private async append(draft: unknown, identity: BusinessRecordIdentity | null = null, recorded_at = this.recordedAt(), authorizeWrite = () => true): Promise<WriteResult> {
    if (this.fault) return this.fault;
    if (!authorizeWrite()) return this.rejected("Write authorization changed before journal append.");
    const clock = new Date(recorded_at);
    const stamp = { time: clock.getTime(), day: `${clock.getFullYear()}-${clock.getMonth()}-${clock.getDate()}`, offset: clock.getTimezoneOffset() };
    const rollover = this.rolloverBeforeAppend(stamp, recorded_at);
    if (rollover) {
      const publication = await rollover;
      if (publication.status !== WriteStatus.Durable) return publication;
      this.lastRecorded = stamp;
      if (!authorizeWrite()) return this.rejected("Write authorization changed before journal append.");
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
    if (result.status === WriteStatus.Durable) this.options.closedSegmentsPublished?.(next.generation.closed_segments.slice(-1));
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
      encoded = this.options.codec.encodeTrusted(draft, {
        record_seq: previous.record_seq + 1,
        prev_record_hash: previous.record_hash,
        event_id: identity?.event_id ?? (this.options.event_id ?? randomUUID)(),
        recorded_at,
        service_instance_id: this.options.service_instance_id,
        segment_id: this.target.segment_id,
      }, this.business);
    } catch (error) {
      return this.rejected(error instanceof Error ? error.message : "Invalid journal record.");
    }
    return this.writeEncodedBatch([encoded]);
  }

  private async writeEncodedBatch(records: readonly EncodedRecord[]): Promise<WriteResult> {
    const last = records[records.length - 1]!;
    const bytes = records.length === 1 ? records[0]!.bytes : Buffer.concat(records.map(entry => entry.bytes));
    const expectedEnd = this.offset + bytes.length;
    if (!Number.isSafeInteger(expectedEnd)) {
      return this.fail(JournalWriterPhase.Append, JournalWriterErrorCode.FileOffsetExhausted, WriteOutcome.NotStarted, last.record.event_id);
    }
    let phase: JournalWriterPhase.Append | JournalWriterPhase.Sync = JournalWriterPhase.Append;
    try {
      const appended = await this.options.files.appendFull(this.target.handle, {
        expected_offset: this.offset, bytes,
      });
      if (appended.status === FileStatus.Fault) {
        return this.fail(JournalWriterPhase.Append, appended.error.code, appended.error.write_outcome, last.record.event_id);
      }
      if (appended.value.start_offset !== this.offset || appended.value.end_offset !== expectedEnd) {
        return this.fail(JournalWriterPhase.Append, JournalWriterErrorCode.OffsetMismatch, WriteOutcome.Uncertain, last.record.event_id);
      }
      phase = JournalWriterPhase.Sync;
      const synced = await this.options.files.sync(this.target.handle);
      if (synced.status === FileStatus.Fault) return this.fail(JournalWriterPhase.Sync, synced.error.code, WriteOutcome.Uncertain, last.record.event_id);
    } catch {
      return this.fail(phase, JournalWriterErrorCode.FilePortThrew, WriteOutcome.Uncertain, last.record.event_id);
    }
    this.offset = expectedEnd;
    this.boundary = Object.freeze({
      event_id: last.record.event_id,
      record_seq: last.record.record_seq,
      record_hash: last.record.record_hash,
      segment_id: last.record.segment_id,
      storage_epoch: this.epoch,
    });
    return { status: WriteStatus.Durable, receipt: this.boundary };
  }

  private rejected(message: string): Exclude<WriteResult, { status: WriteStatus.Durable }> {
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
