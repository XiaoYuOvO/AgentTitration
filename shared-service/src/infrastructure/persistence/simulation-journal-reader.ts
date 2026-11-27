import { WriteOutcome } from "../../../../contracts/src/journal.js";
import type { TailQuarantineEvidence } from "../../../../contracts/src/tail-quarantine.js";
import type { RetainedJournalHistory } from "./retention-archive.js";
import type { RetentionBaseline } from "./retention-baseline.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { FileStatus } from "../../ports/platform.js";
import type { FileHandle, PlatformFault } from "../../ports/platform.js";
import { GENESIS_HASH } from "./journal-codec.js";
import { JournalLineScanner, type LineConsumer } from "./journal-line-scanner.js";
import { DEFAULT_JOURNAL_READ_LIMITS, JournalReadCode, JournalReadFailure, JournalReadPhase,
  JournalSegmentKind, JournalSegmentReferenceSchema, JournalSegmentStatus, journalReadError, openJournalRange } from "./journal-segment-types.js";
import type { JournalReadError, JournalReadLimits, JournalReadPort, JournalSegmentReference, JournalSegmentResult, JournalSegmentSummary } from "./journal-segment-types.js";
import { JournalReplayError, SimulationJournalReplay } from "./simulation-journal-replay.js";

const validateReference = createValidator(JournalSegmentReferenceSchema);
function copyError(error: JournalReadError): JournalReadError {
  return { ...error, platform_fault: error.platform_fault ? { ...error.platform_fault } : null,
    close_fault: error.close_fault ? { ...error.close_fault } : null };
}
function rejected(error: JournalReadError, summary: JournalSegmentSummary | null): JournalSegmentResult {
  return { status: JournalSegmentStatus.Rejected, error: copyError(error), summary };
}
function caught(cause: unknown): JournalReadError {
  if (cause instanceof JournalReadFailure) return cause.detail;
  if (cause instanceof JournalReplayError) return { ...journalReadError(JournalReadPhase.Decode, JournalReadCode.InvalidRecord, cause.message), replay_code: cause.code };
  return journalReadError(JournalReadPhase.Read, JournalReadCode.PortThrew, cause instanceof Error ? cause.message : "File read threw.");
}
function validateLimits(limits: JournalReadLimits): void {
  if (![limits.read_chunk_bytes, limits.max_line_bytes].every(value => Number.isSafeInteger(value) && value >= 1 && value <= 1048576)) {
    throw new RangeError("Invalid journal reader byte limits.");
  }
}
export class JournalSegmentReader {
  private readonly limits: JournalReadLimits;
  protected failure: JournalReadError | null = null;
  protected reading = false;
  protected activeRead = false;
  protected activeComplete = false;

  constructor(private readonly files: JournalReadPort, private readonly consumer: LineConsumer, limits: JournalReadLimits = DEFAULT_JOURNAL_READ_LIMITS) {
    validateLimits(limits);
    this.limits = { ...limits };
  }
  async readSegment(input: JournalSegmentReference): Promise<JournalSegmentResult> {
    if (this.reading) return rejected(journalReadError(JournalReadPhase.Accept, JournalReadCode.Busy, "A journal segment is already being read."), null);
    if (this.failure) return rejected(this.failure, null);
    if (this.activeRead) return this.stop(journalReadError(JournalReadPhase.Accept, JournalReadCode.Stopped, "The active journal segment was already read."), null);
    const checked = validateReference(input);
    if (!checked.valid) return this.stop(journalReadError(JournalReadPhase.Accept, JournalReadCode.InvalidReference, "Invalid journal segment reference."), null);
    const reference = { ...checked.value };
    this.reading = true;
    try {
      this.checkStart(reference);
      return await this.readReference(reference);
    } catch (cause) { return this.stop(caught(cause), null); }
    finally { this.reading = false; }
  }
  status() {
    return { reading: this.reading, active_segment_read: this.activeRead, stopped: this.failure !== null,
      last_verified_boundary: this.consumer.status().last_verified_boundary, error: this.failure ? copyError(this.failure) : null };
  }
  private checkStart(reference: JournalSegmentReference): void {
    if (reference.kind === JournalSegmentKind.Closed && reference.last_record_seq < reference.first_record_seq) {
      throw new JournalReadFailure(journalReadError(JournalReadPhase.Verify, JournalReadCode.InvalidReference, "A closed journal segment must contain records."));
    }
    const boundary = this.consumer.status().last_verified_boundary ?? { record_seq: 0, record_hash: GENESIS_HASH };
    if (reference.first_record_seq !== boundary.record_seq + 1 || reference.prev_record_hash !== boundary.record_hash) {
      throw new JournalReadFailure(journalReadError(JournalReadPhase.Verify, JournalReadCode.BoundaryMismatch, "Journal segment start does not follow the verified prefix."));
    }
  }
  private async readReference(reference: JournalSegmentReference): Promise<JournalSegmentResult> {
    const handle = await this.open(reference.path, reference.kind === JournalSegmentKind.Closed);
    let scanner: JournalLineScanner | undefined, result: JournalSegmentResult;
    try {
      scanner = new JournalLineScanner(this.consumer, reference, this.limits.max_line_bytes);
      result = await this.scan(handle, reference, scanner);
    } catch (cause) { result = rejected(caught(cause), scanner?.summary(false) ?? null); }
    const closeFault = await this.close(handle);
    if (closeFault) {
      const error = result.status === JournalSegmentStatus.Rejected ? result.error
        : journalReadError(JournalReadPhase.Close, JournalReadCode.CloseFailed, "Journal file could not be closed.", closeFault);
      result = rejected({ ...error, close_fault: closeFault }, result.summary);
    }
    if (result.status === JournalSegmentStatus.Rejected) return this.stop(result.error, result.summary);
    if (reference.kind === JournalSegmentKind.Active) {
      this.activeRead = true;
      this.activeComplete = result.status === JournalSegmentStatus.Complete;
    }
    return result;
  }
  private async scan(handle: FileHandle, reference: JournalSegmentReference, scanner: JournalLineScanner): Promise<JournalSegmentResult> {
    for (;;) {
      const max_bytes = reference.kind === JournalSegmentKind.Closed
        ? Math.min(this.limits.read_chunk_bytes, reference.byte_length - scanner.observedBytes + 1) : this.limits.read_chunk_bytes;
      const read = await this.files.read(handle, { offset: scanner.observedBytes, max_bytes });
      if (read.status === FileStatus.Fault) throw new JournalReadFailure(journalReadError(JournalReadPhase.Read, JournalReadCode.ReadFailed, "Journal file read failed.", read.error));
      if (read.value.bytes.byteLength > max_bytes) throw new JournalReadFailure(journalReadError(JournalReadPhase.Read, JournalReadCode.InvalidRead, "Journal read exceeds its requested byte limit."));
      if (read.value.bytes.byteLength === 0 && !read.value.eof) throw new JournalReadFailure(journalReadError(JournalReadPhase.Read, JournalReadCode.NoProgress, "Journal file read made no progress."));
      scanner.accept(read.value.bytes, read.value.eof);
      if (reference.kind === JournalSegmentKind.Closed && scanner.observedBytes > reference.byte_length) {
        throw new JournalReadFailure(journalReadError(JournalReadPhase.Verify, JournalReadCode.LengthMismatch, "Closed journal length mismatch."));
      }
      if (read.value.eof) return this.finish(reference, scanner.summary(true));
    }
  }
  private finish(reference: JournalSegmentReference, summary: JournalSegmentSummary): JournalSegmentResult {
    if (reference.kind === JournalSegmentKind.Closed) {
      const error = this.closedError(reference, summary);
      if (error) return rejected(error, summary);
    }
    return { status: summary.tail ? JournalSegmentStatus.IncompleteTail : JournalSegmentStatus.Complete, summary, error: null };
  }
  private closedError(reference: Extract<JournalSegmentReference, { kind: JournalSegmentKind.Closed }>, summary: JournalSegmentSummary): JournalReadError | null {
    if (summary.tail) return journalReadError(JournalReadPhase.Verify, JournalReadCode.ClosedTail, "A closed journal segment contains an incomplete tail.");
    if (summary.observed_bytes !== reference.byte_length) return journalReadError(JournalReadPhase.Verify, JournalReadCode.LengthMismatch, "Closed journal length mismatch.");
    if (summary.file_sha256 !== reference.sha256) return journalReadError(JournalReadPhase.Verify, JournalReadCode.HashMismatch, "Closed journal hash mismatch.");
    if (summary.last_verified_boundary?.record_seq !== reference.last_record_seq || summary.last_verified_boundary.record_hash !== reference.last_record_hash) {
      return journalReadError(JournalReadPhase.Verify, JournalReadCode.BoundaryMismatch, "Closed journal end does not match its reference.");
    }
    return null;
  }
  private async open(path: string, closed: boolean): Promise<FileHandle> {
    try {
      const opened = await openJournalRange(this.files, path, closed);
      if (opened.status === FileStatus.Fault) throw new JournalReadFailure(journalReadError(JournalReadPhase.Open, JournalReadCode.OpenFailed, "Journal file open failed.", opened.error));
      return opened.value;
    } catch (cause) {
      if (cause instanceof JournalReadFailure) throw cause;
      throw new JournalReadFailure(journalReadError(JournalReadPhase.Open, JournalReadCode.PortThrew, cause instanceof Error ? cause.message : "File open threw."));
    }
  }
  private async close(handle: FileHandle): Promise<PlatformFault | null> {
    try {
      const result = await this.files.close(handle);
      return result.status === FileStatus.Fault ? result.error : null;
    } catch (cause) {
      return { operation: JournalReadPhase.Close, phase: JournalReadPhase.Close, code: JournalReadCode.PortThrew,
        platform_code: null, message: cause instanceof Error ? cause.message : "File close threw.", write_outcome: WriteOutcome.NotStarted };
    }
  }
  private stop(error: JournalReadError, summary: JournalSegmentSummary | null): JournalSegmentResult {
    this.failure = copyError(error);
    return rejected(error, summary);
  }
}

export class SimulationJournalReader extends JournalSegmentReader {
  private readonly replay: SimulationJournalReplay;
  constructor(files: JournalReadPort, storage_epoch: number, limits: JournalReadLimits = DEFAULT_JOURNAL_READ_LIMITS, history?: RetainedJournalHistory) {
    const replay = new SimulationJournalReplay(storage_epoch, history);
    super(files, replay, limits);
    this.replay = replay;
  }
  restoreRetention(saved: RetentionBaseline["state"]) { this.replay.restoreRetention(saved); }
  configureTailQuarantineEvidence(evidence: readonly TailQuarantineEvidence[]): void {
    if (this.reading || this.failure || this.activeRead) throw new Error("Tail evidence must be configured before reading segments.");
    this.replay.configureTailQuarantineEvidence(evidence);
  }
  acceptPublishedPrefix(evidence?: TailQuarantineEvidence): void {
    if (evidence) this.replay.includePublishedTail(evidence);
    this.activeComplete = true;
  }
  recoverySource(): SimulationJournalReplay {
    if (this.reading || this.failure || !this.activeComplete) throw new Error("Journal segments are not complete for recovery.");
    return this.replay.finalizeForRecovery();
  }
  readLabCatalog() { return this.replay.readLabCatalog(); }
  readTask(task_id: string) { return this.replay.readTask(task_id); }
  readDevice(device_id: string) { return this.replay.readDevice(device_id); }
  readInventory(source_id: string) { return this.replay.readInventory(source_id); }

}
