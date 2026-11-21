import { CandidateErrorCode, CandidatePhase } from "./file-verification.js";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
export enum CandidateCreationState {
  NotCreated = "not_created",
  Created = "created",
  Unknown = "unknown",
}
export enum CandidatePreparationStatus {
  Prepared = "prepared",
  Failed = "failed",
}
export enum CandidateState {
  Ready = "ready",
  Publishing = "publishing",
  Published = "published",
  Invalid = "invalid",
  Uncertain = "uncertain",
}
import { FileStatus, PublicationStatus, PublicationMode } from "../../ports/platform.js";
import { createHash } from "node:crypto";
import { win32 } from "node:path";
import type { AtomicFilePort, FileHandle, PublicationResult, RuntimePath } from "../../ports/platform.js";
import { candidateError, closeCandidateHandle, DEFAULT_CANDIDATE_LIMITS, validateCandidateLimits, verifyCandidateFile } from "./file-verification.js";
import type { CandidateError, CandidateLimits, CandidateVerificationPhase, FileReference } from "./file-verification.js";

const prePublishPhases = Object.freeze({
  [CandidatePhase.Open]: CandidatePhase.PrePublishOpen,
  [CandidatePhase.Read]: CandidatePhase.PrePublishRead,
  [CandidatePhase.Verify]: CandidatePhase.PrePublishVerify,
  [CandidatePhase.Close]: CandidatePhase.PrePublishClose,
} satisfies Readonly<Record<CandidateVerificationPhase, CandidatePhase>>);
const postPublishPhases = Object.freeze({
  [CandidatePhase.Open]: CandidatePhase.PostPublishOpen,
  [CandidatePhase.Read]: CandidatePhase.PostPublishRead,
  [CandidatePhase.Verify]: CandidatePhase.PostPublishVerify,
  [CandidatePhase.Close]: CandidatePhase.PostPublishClose,
} satisfies Readonly<Record<CandidateVerificationPhase, CandidatePhase>>);

export type CandidatePreparation =
  | Readonly<{ status: CandidatePreparationStatus.Prepared; reference: FileReference }>
  | Readonly<{ status: CandidatePreparationStatus.Failed; path: RuntimePath; candidate_state: CandidateCreationState; error: CandidateError }>;
export type CandidatePublication = Readonly<{
  status: PublicationStatus;
  reference: FileReference;
  target_path: RuntimePath;
  error: CandidateError | null;
}>;

function validPath(path: RuntimePath): boolean {
  return typeof path === "string" && path.length > 0 && !path.includes("\0");
}

function validPublicationTarget(source_path: RuntimePath, target_path: RuntimePath, mode: PublicationMode): boolean {
  const source = win32.normalize(source_path);
  if (!validPath(target_path)) return false;
  const target = win32.normalize(target_path);
  return source.toLowerCase() !== target.toLowerCase() && win32.dirname(source) === win32.dirname(target)
    && (mode === PublicationMode.CreateOnly || mode === PublicationMode.ReplaceExisting);
}

export type CandidatePreparationFiles = Pick<AtomicFilePort, "createExclusive" | "openExisting" | "read" | "appendFull" | "sync" | "close">;
export class AtomicFilePublisher {
  protected readonly limits: CandidateLimits;
  protected readonly candidates = new Map<string, { reference: FileReference; state: CandidateState }>();

  constructor(protected readonly files: CandidatePreparationFiles, limits: CandidateLimits = DEFAULT_CANDIDATE_LIMITS) {
    validateCandidateLimits(limits);
    this.limits = { ...limits };
  }

  async prepare(path: RuntimePath, input: Uint8Array): Promise<CandidatePreparation> {
    const failed = (error: CandidateError, candidate_state: CandidateCreationState): CandidatePreparation => ({
      status: CandidatePreparationStatus.Failed, path, candidate_state, error,
    });
    if (!validPath(path) || !(input instanceof Uint8Array) || input.length > this.limits.max_file_bytes) {
      return failed(candidateError(CandidatePhase.Prepare, CandidateErrorCode.InvalidCandidateInput, WriteOutcome.NotStarted), CandidateCreationState.NotCreated);
    }
    const bytes = Buffer.from(input);
    const reference = Object.freeze({ path, byte_length: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    let handle: FileHandle;
    try {
      const created = await this.files.createExclusive(path);
      if (created.status === FileStatus.Fault) {
        return failed(candidateError(CandidatePhase.Create, created.error.code, created.error.write_outcome, created.error),
          created.error.write_outcome === WriteOutcome.NotStarted ? CandidateCreationState.NotCreated : CandidateCreationState.Unknown);
      }
      handle = created.value;
    } catch {
      return failed(candidateError(CandidatePhase.Create, CandidateErrorCode.FilePortThrew, WriteOutcome.Uncertain), CandidateCreationState.Unknown);
    }
    let error: CandidateError | null = null;
    let phase: CandidatePhase.Append | CandidatePhase.Sync = CandidatePhase.Append;
    try {
      const written = await this.files.appendFull(handle, { expected_offset: 0, bytes });
      if (written.status === FileStatus.Fault) error = candidateError(CandidatePhase.Append, written.error.code, written.error.write_outcome, written.error);
      else if (written.value.start_offset !== 0 || written.value.end_offset !== reference.byte_length) {
        error = candidateError(CandidatePhase.Append, CandidateErrorCode.OffsetMismatch, WriteOutcome.Uncertain);
      } else {
        phase = CandidatePhase.Sync;
        const synced = await this.files.sync(handle);
        if (synced.status === FileStatus.Fault) error = candidateError(CandidatePhase.Sync, synced.error.code, WriteOutcome.Uncertain, synced.error);
      }
    } catch {
      error = candidateError(phase, CandidateErrorCode.FilePortThrew, WriteOutcome.Uncertain);
    }
    const close_fault = await closeCandidateHandle(this.files, handle);
    if (close_fault) error = error
      ? { ...error, close_fault }
      : { ...candidateError(CandidatePhase.Close, close_fault.code, WriteOutcome.Uncertain, close_fault), close_fault };
    if (error) return failed(error, CandidateCreationState.Created);
    const verified = await verifyCandidateFile(this.files, reference, this.limits);
    if (!verified.ok) return failed(verified.error, CandidateCreationState.Created);
    this.candidates.set(reference.path, { reference, state: CandidateState.Ready });
    return { status: CandidatePreparationStatus.Prepared, reference };
  }

}
export class StagedFileWriter extends AtomicFilePublisher {
  constructor(private readonly atomic: AtomicFilePort, limits: CandidateLimits = DEFAULT_CANDIDATE_LIMITS) {
    super(atomic, limits);
  }
  async publish(reference: FileReference, target_path: RuntimePath, mode: PublicationMode): Promise<CandidatePublication> {
    const result = (status: CandidatePublication["status"], error: CandidateError | null): CandidatePublication => ({ status, reference, target_path, error });
    const candidate = this.candidates.get(reference.path);
    if (candidate?.state === CandidateState.Uncertain) return result(PublicationStatus.Uncertain, candidateError(CandidatePhase.Publish, CandidateErrorCode.PublicationRequiresReconciliation, WriteOutcome.Uncertain));
    if (candidate?.state !== CandidateState.Ready || candidate.reference.sha256 !== reference.sha256 || candidate.reference.byte_length !== reference.byte_length) return result(PublicationStatus.Unchanged, candidateError(CandidatePhase.Publish, CandidateErrorCode.CandidateNotReady, WriteOutcome.NotStarted));
    if (!validPublicationTarget(reference.path, target_path, mode)) {
      return result(PublicationStatus.Unchanged, candidateError(CandidatePhase.Publish, CandidateErrorCode.InvalidPublicationTarget, WriteOutcome.NotStarted));
    }
    candidate.state = CandidateState.Publishing;
    const before = await verifyCandidateFile(this.files, reference, this.limits);
    if (!before.ok) {
      candidate.state = CandidateState.Invalid;
      return result(PublicationStatus.Unchanged, { ...before.error, phase: prePublishPhases[before.error.phase] });
    }
    let publication: PublicationResult;
    try {
      publication = await this.atomic.publishPrepared({ source_path: reference.path, target_path, mode });
    } catch {
      candidate.state = CandidateState.Uncertain;
      return result(PublicationStatus.Uncertain, candidateError(CandidatePhase.Publish, CandidateErrorCode.FilePortThrew, WriteOutcome.Uncertain));
    }
    if (publication.status === PublicationStatus.Unchanged && publication.error?.write_outcome !== WriteOutcome.Uncertain) {
      candidate.state = CandidateState.Ready;
      return result(PublicationStatus.Unchanged, candidateError(CandidatePhase.Publish, publication.error?.code ?? CandidateErrorCode.PublicationUnchanged, WriteOutcome.NotStarted, publication.error));
    }
    candidate.state = CandidateState.Uncertain;
    if (publication.status !== PublicationStatus.Published || publication.error !== null) {
      return result(PublicationStatus.Uncertain, candidateError(CandidatePhase.Publish, publication.error?.code ?? CandidateErrorCode.PublicationUncertain, WriteOutcome.Uncertain, publication.error));
    }
    const after = await verifyCandidateFile(this.files, { ...reference, path: target_path }, this.limits);
    if (!after.ok) return result(PublicationStatus.Uncertain, { ...after.error, phase: postPublishPhases[after.error.phase] });
    candidate.state = CandidateState.Published;
    return result(PublicationStatus.Published, null);
  }
}

export { StagedFileWriter as CandidateFiles };

export { AtomicFilePublisher as CandidatePreparations };
