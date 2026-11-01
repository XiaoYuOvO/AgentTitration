import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { CandidateCreationState, CandidatePreparations, CandidatePreparationStatus } from "./candidate-file.js";
import { CandidateErrorCode, CandidatePhase, candidateError, verifyCandidateFile } from "./file-verification.js";
import type { CandidateError, FileReference } from "./file-verification.js";
import type { JournalReadError } from "./journal-segment-types.js";
import { JournalReadFailure, JournalReadPhase } from "./journal-segment-types.js";
import { PUBLICATION_FILE_LIMIT, PUBLICATION_MANIFEST_PATH, PublicationReadFailure } from "./publication-types.js";
import { publicationHash } from "./publication-validation.js";
import { readPublicationFile } from "./read-publication-file.js";
import { verifySourceFile, verifyTailFile } from "./source-evidence-reader.js";
import { claimPreparedTail, snapshotPreparedTail } from "./tail-isolation.js";
import { TailIsolationFailure, rejectTailIsolation } from "./tail-isolation-types.js";
import type { PreparedTailIsolation, TailIsolationCandidate, TailIsolationFiles } from "./tail-isolation-types.js";
import { createTailPublicationPlan } from "./tail-publication-plan.js";
import type { TailPublicationPlan, TailPublicationPreparation } from "./tail-publication-types.js";

const readPhases = Object.freeze({
  [JournalReadPhase.Accept]: CandidatePhase.Prepare, [JournalReadPhase.Open]: CandidatePhase.Open,
  [JournalReadPhase.Read]: CandidatePhase.Read, [JournalReadPhase.Decode]: CandidatePhase.Verify,
  [JournalReadPhase.Verify]: CandidatePhase.Verify, [JournalReadPhase.Close]: CandidatePhase.Close,
} satisfies Readonly<Record<JournalReadPhase, CandidatePhase>>);

class TailPublicationAttempt {
  private phase = CandidatePhase.Prepare;
  private path: string | null = null;
  private readonly candidates: TailIsolationCandidate[] = [];
  private readonly preparations: CandidatePreparations;
  constructor(private readonly files: TailIsolationFiles) {
    this.preparations = new CandidatePreparations(files, { max_file_bytes: PUBLICATION_FILE_LIMIT, read_chunk_bytes: 65536 });
  }
  async run(source: PreparedTailIsolation, input: unknown): Promise<TailPublicationPreparation> {
    try {
      const snapshot = snapshotPreparedTail(source, this.files), plan = createTailPublicationPlan(snapshot, input);
      await this.preflight(snapshot, plan);
      const claimed = claimPreparedTail(source, this.files);
      const active_segment_file = await this.prepare(plan.targets.active_segment_path, new Uint8Array());
      const generation_file = await this.prepare(plan.targets.generation_path, plan.generation_bytes);
      const manifest_candidate = await this.prepare(plan.targets.manifest_candidate_path, plan.manifest_bytes);
      return { status: CandidatePreparationStatus.Prepared, source_publication: claimed.publication, publication: plan.publication,
        active_segment_file, generation_file, manifest_candidate };
    } catch (cause) { return this.failed(cause); }
  }
  private async preflight(source: PreparedTailIsolation, plan: TailPublicationPlan): Promise<void> {
    this.phase = CandidatePhase.Read; this.path = PUBLICATION_MANIFEST_PATH;
    const current = await readPublicationFile(this.files, this.path);
    if (!current.equals(plan.expected_manifest_bytes)) rejectTailIsolation(CandidatePhase.Verify, CandidateErrorCode.HashMismatch, this.path);
    this.phase = CandidatePhase.Verify; this.path = source.evidence.source_path;
    await verifySourceFile(this.files, source.evidence, source.replacement?.sha256 ?? publicationHash(new Uint8Array()));
    this.path = source.evidence.tail_path;
    await verifyTailFile(this.files, source.evidence);
    if (source.replacement) {
      this.path = source.replacement.path;
      const checked = await verifyCandidateFile(this.files, source.replacement, { read_chunk_bytes: 65536,
        max_file_bytes: Math.max(PUBLICATION_FILE_LIMIT, source.replacement.byte_length) });
      if (!checked.ok) throw new TailIsolationFailure(checked.error, this.path);
    }
  }
  private async prepare(path: string, bytes: Uint8Array): Promise<FileReference> {
    this.phase = CandidatePhase.Prepare; this.path = path;
    const result = await this.preparations.prepare(path, bytes);
    if (result.status === CandidatePreparationStatus.Failed) {
      this.candidates.push({ path, state: result.candidate_state });
      throw new TailIsolationFailure(result.error, path);
    }
    this.candidates.push({ path, state: CandidateCreationState.Created });
    return result.reference;
  }
  private failureError(cause: unknown, read_error: JournalReadError | null): CandidateError {
    if (cause instanceof TailIsolationFailure) return cause.error;
    if (read_error) return { ...candidateError(readPhases[read_error.phase], read_error.platform_fault?.code ?? CandidateErrorCode.InvalidReadResult,
      WriteOutcome.NotStarted, read_error.platform_fault), close_fault: read_error.close_fault };
    const code = cause instanceof PublicationReadFailure ? CandidateErrorCode.HashMismatch : CandidateErrorCode.FilePortThrew;
    return candidateError(this.phase, code, WriteOutcome.NotStarted);
  }
  private failed(cause: unknown): TailPublicationPreparation {
    const read_error = cause instanceof JournalReadFailure ? cause.detail : null;
    const error = this.failureError(cause, read_error);
    const write_outcome = this.candidates.some(candidate => candidate.state !== CandidateCreationState.NotCreated) ? WriteOutcome.Uncertain : WriteOutcome.NotStarted;
    return { status: CandidatePreparationStatus.Failed, path: cause instanceof TailIsolationFailure ? cause.path : this.path,
      error: { ...error, write_outcome }, read_error: read_error ? structuredClone(read_error) : null,
      message: cause instanceof Error ? cause.message : "Publication candidate preparation failed.", candidates: structuredClone(this.candidates) };
  }
}
export function prepareTailPublication(source: PreparedTailIsolation, files: TailIsolationFiles, input: unknown): Promise<TailPublicationPreparation> {
  return new TailPublicationAttempt(files).run(source, input);
}
