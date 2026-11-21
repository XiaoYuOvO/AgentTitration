import type { PublicationGeneration } from "./publication-types.js";
import { immutableCopy } from "../../domain/collections.js";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { CandidateCreationState, AtomicFilePublisher, CandidatePreparationStatus, CandidateState } from "./candidate-file.js";
import { PublicationStatus } from "../../ports/platform.js";
import { PublishedJournalReader } from "./published-journal-reader.js";
import { CandidateErrorCode, CandidatePhase, candidateError, verifyCandidateFile } from "./file-verification.js";
import type { CandidateError, FileReference } from "./file-verification.js";
import type { JournalReadError } from "./journal-segment-types.js";
import { JournalReadFailure, JournalReadPhase } from "./journal-segment-types.js";
import { PUBLICATION_FILE_LIMIT, PublicationReadCode, PublicationReadFailure } from "./publication-types.js";
import type { PublicationReadError } from "./publication-types.js";
import { TailQuarantineFailure } from "./tail-isolation-types.js";
import type { PreparedTailQuarantine, TailQuarantineCandidate, TailQuarantineFiles } from "./tail-isolation-types.js";
import { createTailPublicationPlan, createCompletePublicationPlan } from "./tail-publication-plan.js";
import type { PreparedRecoveryPublication, TailPublicationCommitResult, TailPublicationFiles, TailPublicationPreparation, TailPublicationPlan } from "./tail-publication-types.js";
type CommitFailure = Exclude<TailPublicationCommitResult, { status: PublicationStatus.Published }>;
export class RecoveryPublicationSession {
  readonly #files: TailQuarantineFiles;
  readonly #reader: PublishedJournalReader;
  state = CandidateState.Ready;
  failure: CommitFailure | null = null;
  constructor(reader: PublishedJournalReader, files: TailQuarantineFiles) { this.#reader = reader; this.#files = files; }
  get reader() { return this.#reader; }
  owns(files: TailQuarantineFiles): boolean { return this.#files === files; }
}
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
  private readonly preparations: AtomicFilePublisher;
  constructor(protected readonly files: TailQuarantineFiles) {
    this.preparations = new AtomicFilePublisher(files, { max_file_bytes: PUBLICATION_FILE_LIMIT, read_chunk_bytes: 65536 });
  }
  protected async finish(source: Pick<PreparedTailQuarantine, "publication" | "provenance">, plan: TailPublicationPlan, reader: PublishedJournalReader): Promise<PreparedRecoveryPublication> {
    const active_segment_file = await this.prepare(plan.targets.active_segment_path, new Uint8Array());
    const generation_file = await this.prepare(plan.targets.generation_path, plan.generation_bytes);
    const publication_candidate = await this.prepare(plan.targets.publication_candidate_path, plan.publication_bytes);
    const metadata = immutableCopy({ source_publication: source.publication, publication: plan.publication,
      source_chain: source.provenance.tip, next_chain: plan.next_chain, publication_path: plan.publication_path,
      active_segment_file, generation_file, publication_candidate });
    const result: PreparedRecoveryPublication = Object.freeze({ status: CandidatePreparationStatus.Prepared, ...metadata,
      session: new RecoveryPublicationSession(reader, this.files) });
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
      return await this.finish(source, createTailPublicationPlan(source, input), source.reader);
    } catch (cause) { return this.failed(cause); }
  }
}
class CompletePublicationAttempt extends PublicationPreparationAttempt {
  async run(reader: PublishedJournalReader, input: unknown, baseline?: PublicationGeneration["baseline"]): Promise<TailPublicationPreparation> {
    try {
      const source = PublishedJournalReader.takeCompletePublication(reader, this.files);
      return await this.finish(source, createCompletePublicationPlan(source, input, baseline), reader);
    } catch (cause) { return this.failed(cause); }
  }
}
export function prepareCompletePublication(source: PublishedJournalReader, files: TailQuarantineFiles, input: unknown, baseline?: PublicationGeneration["baseline"]): Promise<TailPublicationPreparation> {
  return new CompletePublicationAttempt(files).run(source, input, baseline);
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
  private phase = CandidatePhase.PrePublishVerify;
  private path: string;
  constructor(private readonly value: PreparedRecoveryPublication, private readonly files: TailPublicationFiles) {
    this.path = value.publication_path;
  }
  async run(): Promise<TailPublicationCommitResult> {
    try {
      const value = this.value, reference = value.publication_candidate;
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
      this.value.session.state = CandidateState.Published;
      return { status: PublicationStatus.Published, publication_path: value.publication_path, reader, error: null, publication_error: null };
    } catch (cause) {
      this.value.session.state = this.dispatched ? CandidateState.Uncertain : CandidateState.Invalid;
      const detail = cause instanceof JournalReadFailure ? cause.detail : null;
      const error = failureError(cause, detail, null, this.phase);
      const result = commitFailure(this.dispatched, this.path, error, null);
      this.value.session.failure = structuredClone(result);
      return result;
    }
  }
  private async verifyFile(reference: FileReference): Promise<void> {
    this.path = reference.path;
    const result = await verifyCandidateFile(this.files, reference, { read_chunk_bytes: 65536,
      max_file_bytes: Math.max(PUBLICATION_FILE_LIMIT, reference.byte_length) });
    if (!result.ok) throw new TailQuarantineFailure({ ...result.error, phase: this.phase }, this.path);
  }
  private async readback(): Promise<PublishedJournalReader> {
    this.phase = CandidatePhase.PostPublishVerify;
    const value = this.value;
    await this.verifyFile({ ...value.publication_candidate, path: value.publication_path });
    await this.verifyFile(value.generation_file);
    await this.verifyFile(value.active_segment_file);
    const generation = value.publication.generation;
    if (generation.source_evidence.length > value.source_publication.generation.source_evidence.length) {
      const evidence = generation.source_evidence.at(-1)!;
      await this.verifyFile({ path: evidence.tail_path, byte_length: evidence.tail_byte_length, sha256: evidence.tail_sha256 });
      const replacement = generation.closed_segments.at(-1);
      if (replacement?.source_evidence_id === evidence.evidence_id) await this.verifyFile(replacement);
    }
    const reader = value.session.reader;
    reader.advancePublication(value);
    return reader;
  }
}

export function publishRecoveryPublication(source: PreparedRecoveryPublication, files: TailPublicationFiles, storage_epoch: number): Promise<TailPublicationCommitResult> {
  const stored = source.session;
  if (!(stored instanceof RecoveryPublicationSession) || !stored.owns(files)) {
    return Promise.resolve(commitFailure(false, null, candidateError(CandidatePhase.Prepare, CandidateErrorCode.CandidateNotReady, WriteOutcome.NotStarted), null));
  }
  if (stored.state === CandidateState.Uncertain && stored.failure) return Promise.resolve(structuredClone(stored.failure));
  if (stored.state !== CandidateState.Ready) {
    return Promise.resolve(commitFailure(false, source.publication_path,
      candidateError(CandidatePhase.Prepare, CandidateErrorCode.CandidateNotReady, WriteOutcome.NotStarted), null));
  }
  if (!Number.isSafeInteger(storage_epoch) || storage_epoch < 1 || storage_epoch >= Number.MAX_SAFE_INTEGER) {
    return Promise.resolve(commitFailure(false, null, candidateError(CandidatePhase.Prepare, CandidateErrorCode.InvalidCandidateInput, WriteOutcome.NotStarted), null));
  }
  stored.state = CandidateState.Publishing;
  return new RecoveryPublicationCommitAttempt(source, files).run();
}
