import type { CalibrationEvidence } from "../../../../contracts/src/calibration-disposition.js";
import type { BusinessJournalEvent as BusinessEvent } from "../../../../contracts/src/journal-entity-delta.js";
import type { RetainedJournalHistory } from "./retention-archive.js";
import type { RetentionBaseline } from "./retention-baseline.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import { BusinessCommitState, snapshotVerifiedCommit, storedBusinessDraft } from "./business-commit-state.js";
import { GENESIS_HASH } from "./journal-codec.js";
import { sameValue } from "../../domain/collections.js";
import type { RecordData } from "./journal-codec.js";
import { createSimulationJournalCodec } from "./simulation-journal-codec.js";
import type { TailQuarantineEvidence } from "../../../../contracts/src/tail-quarantine.js";
import { TailQuarantineJournalState } from "./tail-isolation-journal.js";
import type { DurableFactDraft } from "./business-commit-state.js";
import type { VisionReadyObservationDraft } from "../../../../contracts/src/vision-ready-observation.js";
import type { LabExportReceipt } from "../../../../contracts/src/lab-data-export.js";
import { LabCommitParts } from "./lab-commit-parts.js";
import type { LabPartRecord, LabSealRecord, LabCommitDraft } from "../../../../contracts/src/lab-data-commit.js";
import type { VisionArtifactPayload } from "../../../../contracts/src/vision-artifact.js";
import type { VisionResultPayload } from "../../../../contracts/src/vision-result.js";
import type { VisionProjectCommitDraft } from "../../../../contracts/src/vision-project-create.js";
import type { ReconciliationSubmitInput } from "../../../../contracts/src/reconciliation-submit.js";

export enum JournalReplayStatus {
  VerifiedPrefix = "verified_prefix",
  Rejected = "rejected",
}
export enum JournalReplayErrorCode {
  InvalidRecord = "invalid_record", SegmentMismatch = "segment_mismatch", InvalidFact = "invalid_fact",
  InvalidCommit = "invalid_commit", InvalidMaintenance = "invalid_maintenance", UnsupportedEvent = "unsupported_event",
}
export class JournalReplayError extends Error {
  constructor(readonly code: JournalReplayErrorCode, message: string) { super(message); this.name = "JournalReplayError"; }
}
type FactEvent = JournalEventType.SendIntent | JournalEventType.ProtocolRegistered | JournalEventType.DeviceObservation;
type ReplayEvent = JournalEventType.CalibrationReviewed | JournalEventType.VisionArtifactCommitted | JournalEventType.VisionResultCommitted | JournalEventType.LabDataPart | JournalEventType.LabDataSealed | JournalEventType.LabDataExported | JournalEventType.LabDataCommitted | JournalEventType.HeartbeatWindow | JournalEventType.HeartbeatFailure | FactEvent | BusinessEvent | JournalEventType.TailIsolated | JournalEventType.VisionReadyObserved
  | JournalEventType.VisionProjectCommitted | JournalEventType.ReconciliationCommitted | JournalEventType.SegmentPublished;
type ReplayContext = Readonly<{ labParts: LabCommitParts; business: BusinessCommitState; isolation: TailQuarantineJournalState; receipt: DurableReceipt; previous: DurableReceipt | null }>;
abstract class ReplayHandler<E extends ReplayEvent = ReplayEvent> {
  abstract readonly event_type: E;
  abstract apply(record: RecordData, context: ReplayContext): void;
}
abstract class FactReplayHandler<E extends FactEvent> extends ReplayHandler<E> {
  override apply(record: RecordData, { business, receipt }: ReplayContext): void {
    const draft = { event_type: this.event_type, correlation: record.correlation, payload: record.payload } as DurableFactDraft;
    business.rememberDurableFact(draft, receipt, record.service_instance_id);
  }
}
abstract class BusinessReplayHandler<E extends BusinessEvent> extends ReplayHandler<E> {
  override apply(record: RecordData, { business, receipt }: ReplayContext): void {
    const snapshot = snapshotVerifiedCommit(storedBusinessDraft(record, this.event_type));
    const identity = snapshot.record_identity;
    if (identity && identity.event_id !== receipt.event_id)
      throw new JournalReplayError(JournalReplayErrorCode.InvalidCommit, "Saved event does not match its business identity.");
    if (identity?.previous && (identity.previous.record_seq !== receipt.record_seq - 1 || identity.previous.record_hash !== record.prev_record_hash))
      throw new JournalReplayError(JournalReplayErrorCode.InvalidCommit, "Saved recovery boundary does not match the journal predecessor.");
    const rejected = business.replay(snapshot, receipt);
    if (rejected) throw new JournalReplayError(JournalReplayErrorCode.InvalidCommit, rejected.message);
    business.taskReceipts.remember(snapshot.draft, record.service_instance_id);
  }
}
class VisionReadyReplayHandler extends ReplayHandler<JournalEventType.VisionReadyObserved> {
  override readonly event_type = JournalEventType.VisionReadyObserved;
  override apply(record: RecordData, { business, receipt }: ReplayContext): void {
    const draft = { event_type: this.event_type, correlation: record.correlation, payload: record.payload } as VisionReadyObservationDraft;
    try { business.replayVisionReady(draft, receipt, record.service_instance_id); }
    catch (error) { throw new JournalReplayError(JournalReplayErrorCode.InvalidFact, error instanceof Error ? error.message : "Invalid vision readiness prefix."); }
  }
}
class CalibrationReviewReplayHandler extends ReplayHandler<JournalEventType.CalibrationReviewed> {
  override readonly event_type = JournalEventType.CalibrationReviewed;
  override apply(record: RecordData, { business }: ReplayContext) {
    const evidence = record.payload as CalibrationEvidence;
    if (evidence.request_id !== record.correlation.request_id) throw new Error("校准现场处置编号不符。");
    business.prepareCalibrationEvidence(evidence)();
  }
}
class LabExportReplayHandler extends ReplayHandler<JournalEventType.LabDataExported> {
  override readonly event_type = JournalEventType.LabDataExported;
  override apply(record: RecordData, { business }: ReplayContext): void {
    try { business.registerLabExport(record.payload as LabExportReceipt); }
    catch { throw new JournalReplayError(JournalReplayErrorCode.InvalidCommit, "Duplicate lab export identity."); }
  }
}
class LabPartReplayHandler extends ReplayHandler<JournalEventType.LabDataPart> {
  override readonly event_type = JournalEventType.LabDataPart;
  override apply(record: RecordData, { labParts }: ReplayContext): void { labParts.add(record as LabPartRecord); }
}
class LabSealReplayHandler extends ReplayHandler<JournalEventType.LabDataSealed> {
  override readonly event_type = JournalEventType.LabDataSealed;
  override apply(record: RecordData, { labParts, business }: ReplayContext): void {
    business.prepareLabCommit(labParts.finish(record as LabSealRecord))();
  }
}
class LabCatalogReplayHandler extends ReplayHandler<JournalEventType.LabDataCommitted> {
  override readonly event_type = JournalEventType.LabDataCommitted;
  override apply(record: RecordData, { business }: ReplayContext): void {
    try { business.prepareLabCommit(record.payload as LabCommitDraft["payload"])(); }
    catch { throw new JournalReplayError(JournalReplayErrorCode.InvalidCommit, "Invalid catalog edit history."); }
  }
}
class VisionArtifactReplayHandler extends ReplayHandler<JournalEventType.VisionArtifactCommitted> {
  override readonly event_type = JournalEventType.VisionArtifactCommitted;
  override apply(record: RecordData, { business }: ReplayContext): void {
    const { binding, artifact } = record.payload as VisionArtifactPayload;
    const { request_id, task_id, action_id, vision_session_id } = record.correlation;
    if (!request_id || record.service_instance_id !== binding.service_instance_id || binding.task_id !== task_id || binding.action_id !== action_id ||
      binding.vision_session_id !== vision_session_id || !business.acceptsVisionArtifact(binding, artifact) || business.visionArtifacts.find(record.service_instance_id, request_id))
      throw new JournalReplayError(JournalReplayErrorCode.InvalidCommit, "视觉产物登记与任务绑定或历史状态不符。");
    business.visionArtifacts.publish({ binding, artifact, request_id, recorded_at: record.recorded_at, event_id: record.event_id });
  }
}
class VisionResultReplayHandler extends ReplayHandler<JournalEventType.VisionResultCommitted> {
  override readonly event_type = JournalEventType.VisionResultCommitted;
  override apply(record: RecordData, { business }: ReplayContext): void {
    const payload = record.payload as VisionResultPayload, { binding, progress_seq, result } = payload;
    const { request_id, task_id, action_id, vision_session_id } = record.correlation;
    if (!request_id || record.service_instance_id !== binding.service_instance_id || binding.task_id !== task_id || binding.action_id !== action_id
      || binding.vision_session_id !== vision_session_id || !sameValue(business.prepareVisionResult(binding, progress_seq, result), payload)
      || business.visionResults.find(record.service_instance_id, request_id)) throw new JournalReplayError(JournalReplayErrorCode.InvalidCommit, "视觉结果与任务计量或请求身份不符。");
    business.visionResults.publish({ ...payload, request_id, event_id: record.event_id, recorded_at: record.recorded_at });
  }
}
class VisionProjectReplayHandler extends ReplayHandler<JournalEventType.VisionProjectCommitted> {
  override readonly event_type = JournalEventType.VisionProjectCommitted;
  override apply(record: RecordData, { business }: ReplayContext): void {
    const payload = record.payload as VisionProjectCommitDraft["payload"];
    try { business.visionProjects.publish(payload.project, "parent" in payload ? payload.parent : undefined); }
    catch { throw new JournalReplayError(JournalReplayErrorCode.InvalidCommit, "视觉项目版本链无效。"); }
  }
}
class ReconciliationReplayHandler extends ReplayHandler<JournalEventType.ReconciliationCommitted> {
  override readonly event_type = JournalEventType.ReconciliationCommitted;
  override apply(record: RecordData, { business, receipt }: ReplayContext): void {
    try { business.publishReconciliation(record.payload as ReconciliationSubmitInput, receipt, record.service_instance_id, record.recorded_at); }
    catch (error) { throw new JournalReplayError(JournalReplayErrorCode.InvalidCommit,
      error instanceof Error ? error.message : "Invalid reconciliation history."); }
  }
}
class SendIntentReplayHandler extends FactReplayHandler<JournalEventType.SendIntent> { override readonly event_type = JournalEventType.SendIntent; }
class ProtocolRegisteredReplayHandler extends FactReplayHandler<JournalEventType.ProtocolRegistered> { override readonly event_type = JournalEventType.ProtocolRegistered; }
class DeviceObservationReplayHandler extends FactReplayHandler<JournalEventType.DeviceObservation> { override readonly event_type = JournalEventType.DeviceObservation; }
class TaskAcceptedReplayHandler extends BusinessReplayHandler<JournalEventType.TaskAccepted> { override readonly event_type = JournalEventType.TaskAccepted; }
class TaskControlReplayHandler extends BusinessReplayHandler<JournalEventType.TaskControlCommitted> { override readonly event_type = JournalEventType.TaskControlCommitted; }
class EffectReplayHandler extends BusinessReplayHandler<JournalEventType.EffectCommitted> { override readonly event_type = JournalEventType.EffectCommitted; }
class InitializationReplayHandler extends BusinessReplayHandler<JournalEventType.SimulationInitialized> { override readonly event_type = JournalEventType.SimulationInitialized; }
class FieldInitializationReplayHandler extends BusinessReplayHandler<JournalEventType.FieldInitialized> { override readonly event_type = JournalEventType.FieldInitialized; }
class FieldHandoverReplayHandler extends BusinessReplayHandler<JournalEventType.FieldHandover> { override readonly event_type = JournalEventType.FieldHandover; }
class SimulationLiquidResetReplayHandler extends BusinessReplayHandler<JournalEventType.SimulationLiquidReset> { override readonly event_type = JournalEventType.SimulationLiquidReset; }
class DeviceStateReplayHandler extends BusinessReplayHandler<JournalEventType.DeviceStateCommitted> { override readonly event_type = JournalEventType.DeviceStateCommitted; }
class TaskPositionRefreshReplayHandler extends BusinessReplayHandler<JournalEventType.TaskPositionRefreshed> { override readonly event_type = JournalEventType.TaskPositionRefreshed; }
class WaterLifecycleReplayHandler extends BusinessReplayHandler<JournalEventType.WaterLifecycleCommitted> { override readonly event_type = JournalEventType.WaterLifecycleCommitted; }
class ShakeCompletionReplayHandler extends BusinessReplayHandler<JournalEventType.ShakeLifecycleCommitted> { override readonly event_type = JournalEventType.ShakeLifecycleCommitted; }
class AddLifecycleReplayHandler extends BusinessReplayHandler<JournalEventType.AddLifecycleCommitted> { override readonly event_type = JournalEventType.AddLifecycleCommitted; }
class DropwiseLifecycleReplayHandler extends BusinessReplayHandler<JournalEventType.DropwiseLifecycleCommitted> { override readonly event_type = JournalEventType.DropwiseLifecycleCommitted; }
class BudgetRevisionReplayHandler extends BusinessReplayHandler<JournalEventType.BudgetRevisionCommitted> { override readonly event_type = JournalEventType.BudgetRevisionCommitted; }
class VisionWindowReplayHandler extends BusinessReplayHandler<JournalEventType.VisionContextCommitted> { override readonly event_type = JournalEventType.VisionContextCommitted; }
class TitrationLifecycleReplayHandler extends BusinessReplayHandler<JournalEventType.TitrationLifecycleCommitted> { override readonly event_type = JournalEventType.TitrationLifecycleCommitted; }
class StartupLifecycleReplayHandler extends BusinessReplayHandler<JournalEventType.StartupLifecycleCommitted> { override readonly event_type = JournalEventType.StartupLifecycleCommitted; }
class RecoveryReplayHandler extends BusinessReplayHandler<JournalEventType.RecoveryCommitted> {
  override readonly event_type = JournalEventType.RecoveryCommitted;
  override apply(record: RecordData, context: ReplayContext): void {
    try { context.isolation.requireRecordedBefore(context.receipt.record_seq); }
    catch (cause) { throw new JournalReplayError(JournalReplayErrorCode.InvalidMaintenance,
      cause instanceof Error ? cause.message : "A prior tail isolation record is missing."); }
    super.apply(record, context);
  }
}
class TailQuarantineReplayHandler extends ReplayHandler<JournalEventType.TailIsolated> {
  override readonly event_type = JournalEventType.TailIsolated;
  override apply(record: RecordData, { isolation, receipt }: ReplayContext): void {
    try { isolation.replay(record.payload, receipt); }
    catch (cause) { throw new JournalReplayError(JournalReplayErrorCode.InvalidMaintenance,
      cause instanceof Error ? cause.message : "Invalid tail isolation record."); }
  }
}
class SegmentPublicationReplayHandler extends ReplayHandler<JournalEventType.SegmentPublished> {
  override readonly event_type = JournalEventType.SegmentPublished;
  override apply(record: RecordData, { previous }: ReplayContext): void {
    if (!previous || !("previous_segment_id" in record.payload) || record.payload.previous_segment_id !== previous.segment_id
      || record.segment_id === previous.segment_id) {
      throw new JournalReplayError(JournalReplayErrorCode.InvalidMaintenance, "Segment publication does not match its predecessor.");
    }
  }
}
const handlers = Object.freeze({
  [JournalEventType.HeartbeatWindow]: { event_type: JournalEventType.HeartbeatWindow, apply() {} },
  [JournalEventType.HeartbeatFailure]: { event_type: JournalEventType.HeartbeatFailure, apply() {} },
  [JournalEventType.SegmentPublished]: new SegmentPublicationReplayHandler(),
  [JournalEventType.VisionReadyObserved]: new VisionReadyReplayHandler(),
  [JournalEventType.CalibrationReviewed]: new CalibrationReviewReplayHandler(),
  [JournalEventType.LabDataExported]: new LabExportReplayHandler(),
  [JournalEventType.LabDataPart]: new LabPartReplayHandler(),
  [JournalEventType.LabDataSealed]: new LabSealReplayHandler(),
  [JournalEventType.LabDataCommitted]: new LabCatalogReplayHandler(),
  [JournalEventType.VisionProjectCommitted]: new VisionProjectReplayHandler(),
  [JournalEventType.VisionArtifactCommitted]: new VisionArtifactReplayHandler(),
  [JournalEventType.VisionResultCommitted]: new VisionResultReplayHandler(),
  [JournalEventType.ReconciliationCommitted]: new ReconciliationReplayHandler(),
  [JournalEventType.VisionContextCommitted]: new VisionWindowReplayHandler(),
  [JournalEventType.BudgetRevisionCommitted]: new BudgetRevisionReplayHandler(),
  [JournalEventType.SendIntent]: new SendIntentReplayHandler(),
  [JournalEventType.ProtocolRegistered]: new ProtocolRegisteredReplayHandler(),
  [JournalEventType.DeviceObservation]: new DeviceObservationReplayHandler(),
  [JournalEventType.TaskAccepted]: new TaskAcceptedReplayHandler(),
  [JournalEventType.TaskControlCommitted]: new TaskControlReplayHandler(),
  [JournalEventType.EffectCommitted]: new EffectReplayHandler(),
  [JournalEventType.SimulationInitialized]: new InitializationReplayHandler(),
  [JournalEventType.FieldInitialized]: new FieldInitializationReplayHandler(),
  [JournalEventType.FieldHandover]: new FieldHandoverReplayHandler(),
  [JournalEventType.SimulationLiquidReset]: new SimulationLiquidResetReplayHandler(),
  [JournalEventType.RecoveryCommitted]: new RecoveryReplayHandler(),
  [JournalEventType.DeviceStateCommitted]: new DeviceStateReplayHandler(),
  [JournalEventType.TaskPositionRefreshed]: new TaskPositionRefreshReplayHandler(),
  [JournalEventType.WaterLifecycleCommitted]: new WaterLifecycleReplayHandler(),
  [JournalEventType.ShakeLifecycleCommitted]: new ShakeCompletionReplayHandler(),
  [JournalEventType.AddLifecycleCommitted]: new AddLifecycleReplayHandler(),
  [JournalEventType.DropwiseLifecycleCommitted]: new DropwiseLifecycleReplayHandler(),
  [JournalEventType.StartupLifecycleCommitted]: new StartupLifecycleReplayHandler(),
  [JournalEventType.TitrationLifecycleCommitted]: new TitrationLifecycleReplayHandler(),
  [JournalEventType.TailIsolated]: new TailQuarantineReplayHandler(),
} satisfies { readonly [E in ReplayEvent]: ReplayHandler<E> });
const replayHandlers: ReadonlyMap<string, ReplayHandler> = new Map(Object.entries(handlers));

export class SimulationJournalReplay {
  private readonly codec = createSimulationJournalCodec();
  readonly #labParts = new LabCommitParts();
  readonly #business = new BusinessCommitState();
  #isolation = new TailQuarantineJournalState();
  #evidenceConfigured = false;
  #boundary: DurableReceipt | null = null;
  #failure: JournalReplayError | null = null;
  #sealed = false;
  #claimed = false;
  readonly #segments = new Set<string>();

  restoreRetention(saved: RetentionBaseline["state"]): void {
    if (this.#boundary || this.#failure || this.#sealed) throw new Error("Baseline requires an empty replay.");
    this.#business.restore(saved.business);
    this.#business.restoreRequestHashes(saved.archive);
    this.history?.restore(saved.archive, saved.segments);
    for (const id of saved.segments) this.#segments.add(id);
    this.#boundary = Object.freeze({ ...saved.boundary, storage_epoch: this.storage_epoch });
  }
  constructor(private readonly storage_epoch: number, private readonly history?: RetainedJournalHistory) {
    if (!Number.isSafeInteger(storage_epoch) || storage_epoch < 1 || storage_epoch === Number.MAX_SAFE_INTEGER) throw new RangeError("Invalid recovery storage epoch.");
  }
  configureTailQuarantineEvidence(evidence: readonly TailQuarantineEvidence[]): void {
    if (this.#boundary || this.#sealed || this.#failure || this.#evidenceConfigured) throw new Error("Tail evidence must be configured once before replay.");
    this.#isolation = new TailQuarantineJournalState(evidence);
    this.#evidenceConfigured = true;
  }
  includePublishedTail(evidence: TailQuarantineEvidence): void { this.#isolation.include([evidence]); }
  finalizeForRecovery(): SimulationJournalReplay {
    if (this.#failure) throw this.#failure;
    if (this.#claimed) throw new Error("Recovery state was already claimed.");
    this.#labParts.clear();
    this.#sealed = true;
    return this;
  }
  static takeRecoveryState(source: SimulationJournalReplay, storage_epoch: number, boundary: DurableReceipt | null, segment_id: string): { business: BusinessCommitState; isolation: TailQuarantineJournalState } {
    if (!source.#sealed || source.#claimed || source.#failure) throw new Error("Recovery source is not available.");
    if (storage_epoch !== source.storage_epoch || !sameValue(boundary, source.#boundary) || source.#segments.has(segment_id)) {
      throw new Error("Recovery source epoch, boundary or target segment does not match.");
    }
    const state = { business: source.#business.fork(), isolation: source.#isolation.fork() };
    source.#claimed = true;
    return state;
  }
  consumeLine(line: Uint8Array, expected_segment_id: string): DurableReceipt {
    if (this.#failure) throw this.#failure;
    if (this.#sealed) throw new Error("Journal replay is sealed for recovery.");
    try {
      const record = this.codec.verifyLine(line, this.#boundary ?? { record_seq: 0, record_hash: GENESIS_HASH });
      if (record.segment_id !== expected_segment_id) throw new JournalReplayError(JournalReplayErrorCode.SegmentMismatch, "Journal record belongs to another segment.");
      const handler = replayHandlers.get(record.event_type);
      if (!handler) throw new JournalReplayError(JournalReplayErrorCode.UnsupportedEvent, "Unsupported simulation replay event.");
      const receipt = Object.freeze({ event_id: record.event_id, record_seq: record.record_seq, record_hash: record.record_hash,
        segment_id: record.segment_id, storage_epoch: this.storage_epoch });
      if (record.event_type !== JournalEventType.LabDataPart && record.event_type !== JournalEventType.LabDataSealed) this.#labParts.clear();
      handler.apply(this.codec.expand(record, this.#business), { labParts: this.#labParts, business: this.#business, isolation: this.#isolation, receipt, previous: this.#boundary });
      this.history?.include(record);
      this.#segments.add(record.segment_id);
      this.#boundary = receipt;
      return { ...receipt };
    } catch (error) {
      this.#failure = error instanceof JournalReplayError ? error : new JournalReplayError(JournalReplayErrorCode.InvalidRecord,
        error instanceof Error ? error.message : "Invalid simulation journal record.");
      throw this.#failure;
    }
  }
  status() {
    return { status: this.#failure ? JournalReplayStatus.Rejected : JournalReplayStatus.VerifiedPrefix,
      last_verified_boundary: this.#boundary ? { ...this.#boundary } : null,
      error: this.#failure ? { code: this.#failure.code, message: this.#failure.message } : null };
  }
  readTitrationRefill(request_id: string) { return this.#business.readTitrationRefill(request_id); }
  readTitrationSegment(request_id: string) { return this.#business.readTitrationSegment(request_id); }
  readVisionReady(binding_id: string) { return this.#business.readVisionReady(binding_id); }
  readVisionWindow(commit_id: string) { return this.#business.readVisionWindow(commit_id); }
  readLatestVisionWindow(task_id: string) { return this.#business.readLatestVisionWindow(task_id); }
  readLatestVisionReady(task_id: string) { return this.#business.readLatestVisionReady(task_id); }
  readLabCatalog() { return this.#business.labCatalog; }
  readTask(task_id: string) { return this.#business.readTask(task_id); }
  readDevice(device_id: string) { return this.#business.readDevice(device_id); }
  hasUnsettledDeviceWork() { return this.#business.hasUnsettledDeviceWork(); }
  readInventory(source_id: string) { return this.#business.readInventory(source_id); }
}
