import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { WriteStatus } from "../../../../contracts/src/journal.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import { BusinessCommitPreparationStatus, BusinessCommitState, snapshotBusinessCommit, validateSimulationFact } from "./business-commit-state.js";
import { GENESIS_HASH } from "./journal-codec.js";
import { sameValue } from "../../domain/collections.js";
import type { RecordData } from "./journal-codec.js";
import { createSimulationJournalCodec } from "./simulation-journal-codec.js";
import type { TailQuarantineEvidence } from "../../../../contracts/src/tail-quarantine.js";
import { TailQuarantineJournalState } from "./tail-isolation-journal.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { VisionReadyObservationDraftSchema } from "../../../../contracts/src/vision-ready-observation.js";
import { VisionProjectCreateRecordSchema } from "../../../../contracts/src/vision-project-create.js";
import { ReconciliationSubmitRecordSchema } from "../../../../contracts/src/reconciliation-submit.js";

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
type BusinessEvent = JournalEventType.BudgetRevisionCommitted | JournalEventType.VisionContextCommitted | JournalEventType.TaskAccepted | JournalEventType.TaskControlCommitted | JournalEventType.EffectCommitted | JournalEventType.SimulationInitialized | JournalEventType.RecoveryCommitted | JournalEventType.DeviceStateCommitted | JournalEventType.TaskPositionRefreshed | JournalEventType.WaterLifecycleCommitted | JournalEventType.ShakeLifecycleCommitted | JournalEventType.AddLifecycleCommitted | JournalEventType.DropwiseLifecycleCommitted | JournalEventType.TitrationLifecycleCommitted | JournalEventType.StartupLifecycleCommitted | JournalEventType.SimulationLiquidReset;
type ReplayEvent = FactEvent | BusinessEvent | JournalEventType.TailIsolated | JournalEventType.VisionReadyObserved
  | JournalEventType.VisionProjectCommitted | JournalEventType.ReconciliationCommitted | JournalEventType.SegmentPublished;
type ReplayContext = Readonly<{ business: BusinessCommitState; isolation: TailQuarantineJournalState; receipt: DurableReceipt; previous: DurableReceipt | null }>;
abstract class ReplayHandler<E extends ReplayEvent = ReplayEvent> {
  abstract readonly event_type: E;
  abstract apply(record: RecordData, context: ReplayContext): void;
}
abstract class FactReplayHandler<E extends FactEvent> extends ReplayHandler<E> {
  override apply(record: RecordData, { business, receipt }: ReplayContext): void {
    const checked = validateSimulationFact({ event_type: this.event_type, correlation: record.correlation, payload: record.payload });
    if (!checked.valid) throw new JournalReplayError(JournalReplayErrorCode.InvalidFact, "Invalid reconstructed simulation fact.");
    business.rememberDurableFact(checked.value, receipt, record.service_instance_id);
  }
}
abstract class BusinessReplayHandler<E extends BusinessEvent> extends ReplayHandler<E> {
  override apply(record: RecordData, { business, receipt }: ReplayContext): void {
    const fields: Record<string, unknown> = { ...record.payload };
    const { commit_id, input_event_ids, settlement_keys, changes, ...payload } = fields;
    const snapshot = snapshotBusinessCommit({ event_type: this.event_type, correlation: record.correlation,
      commit_id, input_event_ids, settlement_keys, changes, payload }, true);
    const prepared = business.prepare(snapshot);
    if (prepared.status === BusinessCommitPreparationStatus.Ready) prepared.publish(receipt);
    else if (prepared.status !== WriteStatus.AlreadyCommitted) throw new JournalReplayError(JournalReplayErrorCode.InvalidCommit, prepared.message);
  }
}
class VisionReadyReplayHandler extends ReplayHandler<JournalEventType.VisionReadyObserved> {
  override readonly event_type = JournalEventType.VisionReadyObserved;
  private readonly validate = createValidator(VisionReadyObservationDraftSchema);
  override apply(record: RecordData, { business, receipt }: ReplayContext): void {
    const checked = this.validate({ event_type: this.event_type, correlation: record.correlation, payload: record.payload });
    if (!checked.valid) throw new JournalReplayError(JournalReplayErrorCode.InvalidFact, "Invalid vision readiness observation.");
    try { business.replayVisionReady(checked.value, receipt, record.service_instance_id); }
    catch (error) { throw new JournalReplayError(JournalReplayErrorCode.InvalidFact, error instanceof Error ? error.message : "Invalid vision readiness prefix."); }
  }
}
class VisionProjectReplayHandler extends ReplayHandler<JournalEventType.VisionProjectCommitted> {
  override readonly event_type = JournalEventType.VisionProjectCommitted;
  private readonly validate = createValidator(VisionProjectCreateRecordSchema);
  override apply(record: RecordData, { business }: ReplayContext): void {
    const checked = this.validate(record);
    if (!checked.valid || business.hasVisionProject(checked.value.payload.project.vision_project_id)) {
      throw new JournalReplayError(JournalReplayErrorCode.InvalidCommit, "Invalid or duplicate vision project creation.");
    }
    business.publishVisionProject(checked.value.payload.project);
  }
}
class ReconciliationReplayHandler extends ReplayHandler<JournalEventType.ReconciliationCommitted> {
  override readonly event_type = JournalEventType.ReconciliationCommitted;
  private readonly validate = createValidator(ReconciliationSubmitRecordSchema);
  override apply(record: RecordData, { business, receipt }: ReplayContext): void {
    const checked = this.validate(record);
    if (!checked.valid) throw new JournalReplayError(JournalReplayErrorCode.InvalidCommit, "Invalid reconciliation record.");
    try { business.publishReconciliation(checked.value.payload, receipt, checked.value.service_instance_id, checked.value.recorded_at); }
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
  [JournalEventType.SegmentPublished]: new SegmentPublicationReplayHandler(),
  [JournalEventType.VisionReadyObserved]: new VisionReadyReplayHandler(),
  [JournalEventType.VisionProjectCommitted]: new VisionProjectReplayHandler(),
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
  readonly #business = new BusinessCommitState();
  #isolation = new TailQuarantineJournalState();
  #evidenceConfigured = false;
  #boundary: DurableReceipt | null = null;
  #failure: JournalReplayError | null = null;
  #sealed = false;
  #claimed = false;
  readonly #segments = new Set<string>();

  constructor(private readonly storage_epoch: number) {
    if (!Number.isSafeInteger(storage_epoch) || storage_epoch < 1 || storage_epoch === Number.MAX_SAFE_INTEGER) throw new RangeError("Invalid recovery storage epoch.");
  }
  configureTailQuarantineEvidence(evidence: readonly TailQuarantineEvidence[]): void {
    if (this.#boundary || this.#sealed || this.#failure || this.#evidenceConfigured) throw new Error("Tail evidence must be configured once before replay.");
    this.#isolation = new TailQuarantineJournalState(evidence);
    this.#evidenceConfigured = true;
  }
  sealForRecovery(): SimulationJournalReplay {
    if (this.#failure) throw this.#failure;
    if (this.#claimed) throw new Error("Recovery state was already claimed.");
    this.#sealed = true;
    return this;
  }
  static claimRecoveryState(source: SimulationJournalReplay, storage_epoch: number, boundary: DurableReceipt | null, segment_id: string): { business: BusinessCommitState; isolation: TailQuarantineJournalState } {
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
      handler.apply(record, { business: this.#business, isolation: this.#isolation, receipt, previous: this.#boundary });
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
  readTask(task_id: string) { return this.#business.readTask(task_id); }
  readDevice(device_id: string) { return this.#business.readDevice(device_id); }
  readInventory(source_id: string) { return this.#business.readInventory(source_id); }
}
