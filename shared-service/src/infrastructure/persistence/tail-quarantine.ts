import { createHash } from "node:crypto";
import type { Hash } from "node:crypto";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { FileStatus } from "../../ports/platform.js";
import type { FileHandle, FileResult } from "../../ports/platform.js";
import { CandidateCreationState, CandidatePreparationStatus } from "./candidate-file.js";
import { CandidateErrorCode, CandidatePhase, DEFAULT_CANDIDATE_LIMITS, candidateError, closeCandidateHandle, verifyCandidateFile } from "./file-verification.js";
import type { FileReference } from "./file-verification.js";
import { PublishedJournalReader } from "./published-journal-reader.js";
import { TailQuarantineFailure, rejectTailQuarantine } from "./tail-isolation-types.js";
import type { PreparedTailQuarantine, TailQuarantineCloseFault, TailQuarantineContext, TailQuarantineFiles, TailQuarantinePreparation } from "./tail-isolation-types.js";
import type { SourceEvidence } from "./source-evidence-types.js";

type Output = { path: string; handle: FileHandle; offset: number; hash: Hash };
type Copied = { context: TailQuarantineContext; prefix: FileReference | null; tail: FileReference };
const reference = (output: Output): FileReference => ({ path: output.path, byte_length: output.offset, sha256: output.hash.copy().digest("hex") });

class TailQuarantineAttempt {
  private phase = CandidatePhase.Prepare;
  private path: string | null = null;
  private readonly handles: { path: string; handle: FileHandle }[] = [];
  private readonly candidates: { path: string; state: CandidateCreationState }[] = [];
  constructor(private readonly files: TailQuarantineFiles) {}

  async run(source: PublishedJournalReader, input: unknown): Promise<TailQuarantinePreparation> {
    let copied: { value: Copied; error: null } | { value: null; error: TailQuarantineFailure };
    try { copied = { value: await this.copy(source, input), error: null }; }
    catch (cause) { copied = { value: null, error: this.caught(cause) }; }
    const close_faults = await this.closeAll();
    if (copied.error !== null) return this.failed(copied.error, close_faults);
    const first = close_faults[0];
    if (first) return this.failed(new TailQuarantineFailure(candidateError(CandidatePhase.Close, first.fault.code, WriteOutcome.Uncertain, first.fault), first.path), close_faults);
    try { return await this.verify(copied.value); }
    catch (cause) { return this.failed(this.caught(cause), []); }
  }
  private async copy(source: PublishedJournalReader, input: unknown): Promise<Copied> {
    const context = PublishedJournalReader.claimTailQuarantine(source, this.files, input), evidence = context.evidence;
    const handle = await this.perform(CandidatePhase.Open, evidence.source_path, () => this.files.open(evidence.source_path));
    this.handles.push({ path: evidence.source_path, handle });
    const prefix = context.replacement_path === null ? null : await this.create(context.replacement_path);
    const tail = await this.create(evidence.tail_path);
    await this.transfer(handle, evidence, prefix, tail);
    for (const output of [prefix, tail]) {
      if (output) await this.perform(CandidatePhase.Sync, output.path, () => this.files.sync(output.handle));
    }
    return { context, prefix: prefix ? reference(prefix) : null, tail: reference(tail) };
  }
  private async create(path: string): Promise<Output> {
    const candidate = { path, state: CandidateCreationState.Unknown };
    this.candidates.push(candidate);
    let handle: FileHandle;
    try { handle = await this.perform(CandidatePhase.Create, path, () => this.files.createExclusive(path)); }
    catch (cause) {
      if (cause instanceof TailQuarantineFailure && cause.error.platform_fault?.write_outcome === WriteOutcome.NotStarted) candidate.state = CandidateCreationState.NotCreated;
      throw cause;
    }
    candidate.state = CandidateCreationState.Created;
    this.handles.push({ path, handle });
    return { path, handle, offset: 0, hash: createHash("sha256") };
  }
  private async transfer(handle: FileHandle, evidence: SourceEvidence, prefix: Output | null, tail: Output): Promise<void> {
    const hash = createHash("sha256");
    let offset = 0;
    for (;;) {
      const { bytes, eof } = await this.read(handle, evidence, offset);
      hash.update(bytes);
      const split = Math.min(bytes.byteLength, Math.max(0, evidence.valid_prefix_bytes - offset));
      if (prefix && split > 0) await this.append(prefix, bytes.subarray(0, split));
      if (bytes.byteLength > split) await this.append(tail, bytes.subarray(split));
      offset += bytes.byteLength;
      if (eof) {
        if (offset !== evidence.source_byte_length) rejectTailQuarantine(CandidatePhase.Verify, CandidateErrorCode.LengthMismatch, evidence.source_path);
        if (hash.digest("hex") !== evidence.source_sha256 || reference(tail).sha256 !== evidence.tail_sha256) {
          rejectTailQuarantine(CandidatePhase.Verify, CandidateErrorCode.HashMismatch, evidence.source_path);
        }
        return;
      }
    }
  }
  private async read(handle: FileHandle, evidence: SourceEvidence, offset: number) {
    const max_bytes = Math.min(65536, evidence.source_byte_length - offset + 1);
    const value = await this.perform(CandidatePhase.Read, evidence.source_path, () => this.files.read(handle, { offset, max_bytes }));
    if (!(value.bytes instanceof Uint8Array) || typeof value.eof !== "boolean" || value.bytes.byteLength > max_bytes) {
      rejectTailQuarantine(CandidatePhase.Read, CandidateErrorCode.InvalidReadResult, evidence.source_path);
    }
    if (value.bytes.byteLength === 0 && !value.eof) rejectTailQuarantine(CandidatePhase.Read, CandidateErrorCode.NoReadProgress, evidence.source_path);
    if (value.bytes.byteLength > evidence.source_byte_length - offset) rejectTailQuarantine(CandidatePhase.Verify, CandidateErrorCode.LengthMismatch, evidence.source_path);
    return value;
  }
  private async append(output: Output, bytes: Uint8Array): Promise<void> {
    const end = output.offset + bytes.byteLength;
    output.hash.update(bytes);
    const appended = await this.perform(CandidatePhase.Append, output.path, () => this.files.appendFull(output.handle, { expected_offset: output.offset, bytes }));
    if (appended.start_offset !== output.offset || appended.end_offset !== end) rejectTailQuarantine(CandidatePhase.Append, CandidateErrorCode.OffsetMismatch, output.path);
    output.offset = end;
  }
  private async verify(copied: Copied): Promise<TailQuarantinePreparation> {
    for (const file of [copied.prefix, copied.tail]) {
      if (!file) continue;
      this.phase = CandidatePhase.Verify; this.path = file.path;
      const checked = await verifyCandidateFile(this.files, file, { read_chunk_bytes: 65536,
        max_file_bytes: Math.max(DEFAULT_CANDIDATE_LIMITS.max_file_bytes, file.byte_length) });
      if (!checked.ok) throw new TailQuarantineFailure(checked.error, file.path);
    }
    const { context, prefix } = copied, evidence = context.evidence;
    const replacement = prefix ? { path: prefix.path, segment_id: evidence.segment_id, first_record_seq: evidence.first_record_seq,
      prev_record_hash: evidence.prev_record_hash, byte_length: prefix.byte_length, sha256: prefix.sha256,
      last_record_seq: evidence.last_record_seq, last_record_hash: evidence.last_record_hash, source_evidence_id: evidence.evidence_id } : null;
    return { status: CandidatePreparationStatus.Prepared, publication: context.publication, provenance: context.provenance, evidence, replacement };
  }
  private async perform<T>(phase: CandidatePhase, path: string, operation: () => Promise<FileResult<T>>): Promise<T> {
    this.phase = phase; this.path = path;
    const result = await operation();
    if (result.status === FileStatus.Fault) throw new TailQuarantineFailure(candidateError(phase, result.error.code, WriteOutcome.Uncertain, result.error), path);
    return result.value;
  }
  private async closeAll(): Promise<TailQuarantineCloseFault[]> {
    const faults: TailQuarantineCloseFault[] = [];
    for (const entry of [...this.handles].reverse()) {
      const fault = await closeCandidateHandle(this.files, entry.handle);
      if (fault) faults.push({ path: entry.path, fault });
    }
    return faults;
  }
  private caught(cause: unknown): TailQuarantineFailure {
    return cause instanceof TailQuarantineFailure ? cause
      : new TailQuarantineFailure(candidateError(this.phase, CandidateErrorCode.FilePortThrew, WriteOutcome.Uncertain), this.path);
  }
  private failed(failure: TailQuarantineFailure, faults: readonly TailQuarantineCloseFault[]): TailQuarantinePreparation {
    const close_faults = [...faults];
    if (failure.error.close_fault && !close_faults.some(entry => entry.fault === failure.error.close_fault)) {
      close_faults.push({ path: failure.path!, fault: failure.error.close_fault });
    }
    const write_outcome = this.candidates.some(candidate => candidate.state !== CandidateCreationState.NotCreated) ? WriteOutcome.Uncertain : WriteOutcome.NotStarted;
    return { status: CandidatePreparationStatus.Failed, path: failure.path,
      error: { ...failure.error, write_outcome, close_fault: close_faults[0]?.fault ?? null },
      candidates: structuredClone(this.candidates), close_faults: structuredClone(close_faults) };
  }
}
const preparedSources = new WeakMap<PreparedTailQuarantine, { files: TailQuarantineFiles; value: PreparedTailQuarantine; claimed: boolean }>();
function preparedSource(source: PreparedTailQuarantine, files: TailQuarantineFiles) {
  const stored = preparedSources.get(source);
  if (!stored || stored.files !== files || stored.claimed) rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.CandidateNotReady);
  return stored;
}
export function snapshotPreparedTail(source: PreparedTailQuarantine, files: TailQuarantineFiles): PreparedTailQuarantine {
  return structuredClone(preparedSource(source, files).value);
}
export function claimPreparedTail(source: PreparedTailQuarantine, files: TailQuarantineFiles): PreparedTailQuarantine {
  const stored = preparedSource(source, files), copy = structuredClone(stored.value);
  stored.claimed = true;
  return copy;
}
export async function prepareTailQuarantine(source: PublishedJournalReader, files: TailQuarantineFiles, input: unknown): Promise<TailQuarantinePreparation> {
  const result = await new TailQuarantineAttempt(files).run(source, input);
  if (result.status === CandidatePreparationStatus.Prepared) preparedSources.set(result, { files, value: structuredClone(result), claimed: false });
  return result;
}
