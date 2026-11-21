import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { CandidateCreationState, CandidatePreparations, CandidatePreparationStatus, CandidateState } from "./candidate-file.js";
import { PublicationStatus } from "../../ports/platform.js";
import { PublishedJournalReader } from "./published-journal-reader.js";
import { CandidateErrorCode, CandidatePhase, candidateError, verifyCandidateFile } from "./file-verification.js";
import type { CandidateError, FileReference } from "./file-verification.js";
import type { JournalReadError } from "./journal-segment-types.js";
import { JournalReadFailure, JournalReadPhase } from "./journal-segment-types.js";
import { PUBLICATION_FILE_LIMIT, PUBLICATION_MANIFEST_PATH, PublicationReadCode, PublicationReadFailure, PublicationReadStatus } from "./publication-types.js";
import type { PublicationReadError } from "./publication-types.js";
import { canonicalJson } from "./canonical-json.js";
import { publicationHash } from "./publication-validation.js";
import { readPublicationChain } from "./read-publication-chain.js";
import { verifySourceFile, verifyTailFile } from "./source-evidence-reader.js";
import { claimPreparedTail, snapshotPreparedTail } from "./tail-quarantine.js";
import { TailQuarantineFailure, rejectTailQuarantine } from "./tail-isolation-types.js";
import type { PreparedTailQuarantine, TailQuarantineCandidate, TailQuarantineFiles } from "./tail-isolation-types.js";
import { createTailPublicationPlan, createCompletePublicationPlan } from "./tail-publication-plan.js";
import type { PreparedTailPublication, TailPublicationCommitResult, TailPublicationFiles, TailPublicationPreparation, TailPublicationPlan } from "./tail-publication-types.js";
import { TailPublicationSource, CompletePublicationCommitSource } from "./publication-commit-source.js";
import type { PublicationCommitSource } from "./publication-commit-source.js";

type CommitFailure = Exclude<TailPublicationCommitResult, { status: PublicationStatus.Published }>;
type StoredPublication = { files: TailQuarantineFiles; value: PreparedTailPublication; source: PublicationCommitSource;
  state: CandidateState; failure: CommitFailure | null };
const preparedPublications = new WeakMap<PreparedTailPublication, StoredPublication>();

const readPhases = Object.freeze({
  [JournalReadPhase.Accept]: CandidatePhase.Prepare, [JournalReadPhase.Open]: CandidatePhase.Open,
  [JournalReadPhase.Read]: CandidatePhase.Read, [JournalReadPhase.Decode]: CandidatePhase.Verify,
  [JournalReadPhase.Verify]: CandidatePhase.Verify, [JournalReadPhase.Close]: CandidatePhase.Close,
} satisfies Readonly<Record<JournalReadPhase, CandidatePhase>>);

function failureError(cause: unknown, read_error: JournalReadError | null, publication_error: PublicationReadError | null, phase: CandidatePhase): CandidateError {
  if (cause instanceof TailQuarantineFailure) return cause.error;
  if (publication_error) return { ...candidateError(read_error ? readPhases[read_error.phase] : CandidatePhase.Verify,
    publication_error.code, WriteOutcome.NotStarted, read_error?.platform_fault ?? null), close_fault: read_error?.close_fault ?? null };
  if (read_error) return { ...candidateError(readPhases[read_error.phase], read_error.platform_fault?.code ?? CandidateErrorCode.InvalidReadResult,
    WriteOutcome.NotStarted, read_error.platform_fault), close_fault: read_error.close_fault };
  const code = cause instanceof PublicationReadFailure
    ? (cause.code === PublicationReadCode.PublicationLimit ? cause.code : CandidateErrorCode.HashMismatch) : CandidateErrorCode.FilePortThrew;
  return candidateError(phase, code, WriteOutcome.NotStarted);
}

abstract class PublicationPreparationAttempt {
  protected phase = CandidatePhase.Prepare;
  protected path: string | null = null;
  protected publicationError: PublicationReadError | null = null;
  private readonly candidates: TailQuarantineCandidate[] = [];
  private readonly preparations: CandidatePreparations;
  constructor(protected readonly files: TailQuarantineFiles) {
    this.preparations = new CandidatePreparations(files, { max_file_bytes: PUBLICATION_FILE_LIMIT, read_chunk_bytes: 65536 });
  }
  protected async finish(source: PublicationCommitSource, plan: TailPublicationPlan): Promise<PreparedTailPublication> {
    const active_segment_file = await this.prepare(plan.targets.active_segment_path, new Uint8Array());
    const generation_file = await this.prepare(plan.targets.generation_path, plan.generation_bytes);
    const publication_candidate = await this.prepare(plan.targets.publication_candidate_path, plan.publication_bytes);
    const result: PreparedTailPublication = { status: CandidatePreparationStatus.Prepared, source_publication: structuredClone(source.publication), publication: plan.publication,
      source_chain: structuredClone(source.provenance.tip), next_chain: plan.next_chain, publication_path: plan.publication_path,
      active_segment_file, generation_file, publication_candidate };
    preparedPublications.set(result, { files: this.files, value: structuredClone(result), source, state: CandidateState.Ready, failure: null });
    return result;
  }
  private async prepare(path: string, bytes: Uint8Array): Promise<FileReference> {
    this.phase = CandidatePhase.Prepare; this.path = path;
    const result = await this.preparations.prepare(path, bytes);
    if (result.status === CandidatePreparationStatus.Failed) {
      this.candidates.push({ path, state: result.candidate_state });
      throw new TailQuarantineFailure(result.error, path);
    }
    this.candidates.push({ path, state: CandidateCreationState.Created });
    return result.reference;
  }
  protected failed(cause: unknown): TailPublicationPreparation {
    const read_error = this.publicationError?.detail ?? (cause instanceof JournalReadFailure ? cause.detail : null);
    const error = failureError(cause, read_error, this.publicationError, this.phase);
    const write_outcome = this.candidates.some(candidate => candidate.state !== CandidateCreationState.NotCreated) ? WriteOutcome.Uncertain : WriteOutcome.NotStarted;
    return { status: CandidatePreparationStatus.Failed, path: cause instanceof TailQuarantineFailure ? cause.path : this.path,
      error: { ...error, write_outcome }, read_error: read_error ? structuredClone(read_error) : null,
      publication_error: this.publicationError ? structuredClone(this.publicationError) : null,
      message: cause instanceof Error ? cause.message : "Publication candidate preparation failed.", candidates: structuredClone(this.candidates) };
  }
}
class TailPublicationAttempt extends PublicationPreparationAttempt {
  async run(source: PreparedTailQuarantine, input: unknown): Promise<TailPublicationPreparation> {
    try {
      const snapshot = snapshotPreparedTail(source, this.files), plan = createTailPublicationPlan(snapshot, input);
      await this.preflight(snapshot);
      const claimed = claimPreparedTail(source, this.files);
      return await this.finish(new TailPublicationSource(claimed), plan);
    } catch (cause) { return this.failed(cause); }
  }
  private async preflight(source: PreparedTailQuarantine): Promise<void> {
    this.phase = CandidatePhase.Read; this.path = PUBLICATION_MANIFEST_PATH;
    const current = await readPublicationChain(this.files);
    if (!current.ok) {
      this.path = current.error.path; this.publicationError = current.error;
      throw new PublicationReadFailure(current.error.code, current.error.message, current.error.detail);
    }
    if (canonicalJson(current.chain) !== canonicalJson(source.provenance.tip) || canonicalJson(current.publication) !== canonicalJson(source.publication)) {
      rejectTailQuarantine(CandidatePhase.Verify, CandidateErrorCode.HashMismatch, this.path);
    }
    this.phase = CandidatePhase.Verify; this.path = source.evidence.source_path;
    await verifySourceFile(this.files, source.evidence, source.replacement?.sha256 ?? publicationHash(new Uint8Array()));
    this.path = source.evidence.tail_path;
    await verifyTailFile(this.files, source.evidence);
    if (source.replacement) {
      this.path = source.replacement.path;
      const checked = await verifyCandidateFile(this.files, source.replacement, { read_chunk_bytes: 65536,
        max_file_bytes: Math.max(PUBLICATION_FILE_LIMIT, source.replacement.byte_length) });
      if (!checked.ok) throw new TailQuarantineFailure(checked.error, this.path);
    }
  }
}
class CompletePublicationAttempt extends PublicationPreparationAttempt {
  async run(reader: PublishedJournalReader, input: unknown): Promise<TailPublicationPreparation> {
    try {
      const snapshot = PublishedJournalReader.claimCompletePublication(reader, this.files);
      const plan = createCompletePublicationPlan(snapshot, input), source = new CompletePublicationCommitSource(snapshot);
      this.phase = CandidatePhase.Read; this.path = PUBLICATION_MANIFEST_PATH;
      const current = new PublishedJournalReader(this.files, snapshot.storage_epoch), result = await current.read();
      this.publicationError = result.error;
      if (result.error) {
        this.path = result.error.path;
        throw new PublicationReadFailure(result.error.code, result.error.message, result.error.detail);
      }
      if (result.status !== source.status) rejectTailQuarantine(CandidatePhase.Verify, CandidateErrorCode.HashMismatch, this.path);
      source.assertCurrent(current, this.files);
      return await this.finish(source, plan);
    } catch (cause) { return this.failed(cause); }
  }
}
export function prepareCompletePublication(source: PublishedJournalReader, files: TailQuarantineFiles, input: unknown): Promise<TailPublicationPreparation> {
  return new CompletePublicationAttempt(files).run(source, input);
}
export function prepareTailPublication(source: PreparedTailQuarantine, files: TailQuarantineFiles, input: unknown): Promise<TailPublicationPreparation> {
  return new TailPublicationAttempt(files).run(source, input);
}

function commitFailure(uncertain: boolean, path: string | null, error: CandidateError, publication_error: PublicationReadError | null): CommitFailure {
  const fields = { path, reader: null, error: { ...error,
    write_outcome: uncertain ? WriteOutcome.Uncertain : WriteOutcome.NotStarted }, publication_error };
  return uncertain ? { status: PublicationStatus.Uncertain, ...fields } : { status: PublicationStatus.Unchanged, ...fields };
}

class RecoveryPublicationCommitAttempt {
  private dispatched = false;
  private publicationError: PublicationReadError | null = null;
  private phase = CandidatePhase.PrePublishVerify;
  private path: string;
  constructor(private readonly stored: StoredPublication, private readonly files: TailPublicationFiles, private readonly epoch: number) {
    this.path = stored.value.publication_path;
  }
  async run(): Promise<TailPublicationCommitResult> {
    try {
      await this.preflight();
      const value = this.stored.value, reference = value.publication_candidate;
      this.phase = CandidatePhase.Publish; this.path = value.publication_path; this.dispatched = true;
      const result = await this.files.publishCreateOnly({ source_path: reference.path, target_path: value.publication_path,
        expected_source: { byte_length: reference.byte_length, sha256: reference.sha256 } });
      if (result.status === PublicationStatus.Unchanged && result.error?.write_outcome !== WriteOutcome.Uncertain) {
        this.dispatched = false;
        throw new TailQuarantineFailure(candidateError(this.phase, result.error?.code ?? CandidateErrorCode.PublicationUnchanged,
          WriteOutcome.NotStarted, result.error), this.path);
      }
      if (result.status !== PublicationStatus.Published || result.error !== null) {
        throw new TailQuarantineFailure(candidateError(this.phase, result.error?.code ?? CandidateErrorCode.PublicationUncertain,
          WriteOutcome.Uncertain, result.error), this.path);
      }
      const reader = await this.readback();
      this.stored.state = CandidateState.Published;
      return { status: PublicationStatus.Published, publication_path: value.publication_path, reader, error: null, publication_error: null };
    } catch (cause) {
      this.stored.state = this.dispatched ? CandidateState.Uncertain : CandidateState.Invalid;
      const detail = this.publicationError?.detail ?? (cause instanceof JournalReadFailure ? cause.detail : null);
      const error = failureError(cause, detail, this.publicationError, this.phase);
      const result = commitFailure(this.dispatched, this.path, error, this.publicationError ? structuredClone(this.publicationError) : null);
      this.stored.failure = structuredClone(result);
      return result;
    }
  }
  private async preflight(): Promise<void> {
    const source = this.stored.source, value = this.stored.value;
    this.path = PUBLICATION_MANIFEST_PATH;
    const reader = new PublishedJournalReader(this.files, this.epoch), result = await reader.read();
    this.publicationError = result.error;
    if (result.status !== source.status) {
      this.path = result.error?.path ?? this.path;
      if (result.error) throw new PublicationReadFailure(result.error.code, result.error.message, result.error.detail);
      rejectTailQuarantine(this.phase, CandidateErrorCode.HashMismatch, this.path);
    }
    source.assertCurrent(reader, this.files);
    for (const reference of [value.active_segment_file, value.generation_file, value.publication_candidate, ...source.extra_files]) {
      await this.verifyFile(reference);
    }
  }
  private async verifyFile(reference: FileReference): Promise<void> {
    this.path = reference.path;
    const result = await verifyCandidateFile(this.files, reference, { read_chunk_bytes: 65536,
      max_file_bytes: Math.max(PUBLICATION_FILE_LIMIT, reference.byte_length) });
    if (!result.ok) throw new TailQuarantineFailure(result.error, this.path);
  }
  private async readback(): Promise<PublishedJournalReader> {
    this.phase = CandidatePhase.PostPublishVerify; this.path = this.stored.value.publication_path;
    const selected = await readPublicationChain(this.files);
    if (!selected.ok) {
      this.publicationError = selected.error; this.path = selected.error.path;
      throw new PublicationReadFailure(selected.error.code, selected.error.message, selected.error.detail);
    }
    if (canonicalJson(selected.chain) !== canonicalJson(this.stored.value.next_chain)) {
      rejectTailQuarantine(this.phase, CandidateErrorCode.HashMismatch, this.path);
    }
    const reader = new PublishedJournalReader(this.files, this.epoch), result = await reader.read();
    this.publicationError = result.error;
    if (result.status !== PublicationReadStatus.VerifiedPrefix) {
      this.path = result.error?.path ?? this.path;
      throw new PublicationReadFailure(result.error?.code ?? PublicationReadCode.SegmentFailed, "Published journal readback failed.", result.error?.detail);
    }
    const active = this.stored.value.publication.generation.active_segment;
    const boundary = result.last_verified_boundary ?? { record_seq: active.first_record_seq - 1, record_hash: active.prev_record_hash };
    const expected = this.stored.source.boundary;
    if (canonicalJson(result.publication) !== canonicalJson(this.stored.value.publication)
      || boundary.record_seq !== expected.record_seq || boundary.record_hash !== expected.record_hash) {
      rejectTailQuarantine(this.phase, CandidateErrorCode.HashMismatch, this.path);
    }
    return reader;
  }
}

export function publishRecoveryPublication(source: PreparedTailPublication, files: TailPublicationFiles, storage_epoch: number): Promise<TailPublicationCommitResult> {
  const stored = preparedPublications.get(source);
  if (!stored || stored.files !== files) {
    return Promise.resolve(commitFailure(false, null, candidateError(CandidatePhase.Prepare, CandidateErrorCode.CandidateNotReady, WriteOutcome.NotStarted), null));
  }
  if (stored.state === CandidateState.Uncertain && stored.failure) return Promise.resolve(structuredClone(stored.failure));
  if (stored.state !== CandidateState.Ready) {
    return Promise.resolve(commitFailure(false, stored.value.publication_path,
      candidateError(CandidatePhase.Prepare, CandidateErrorCode.CandidateNotReady, WriteOutcome.NotStarted), null));
  }
  if (!Number.isSafeInteger(storage_epoch) || storage_epoch < 1 || storage_epoch >= Number.MAX_SAFE_INTEGER) {
    return Promise.resolve(commitFailure(false, null, candidateError(CandidatePhase.Prepare, CandidateErrorCode.InvalidCandidateInput, WriteOutcome.NotStarted), null));
  }
  stored.state = CandidateState.Publishing;
  return new RecoveryPublicationCommitAttempt(stored, files, storage_epoch).run();
}
