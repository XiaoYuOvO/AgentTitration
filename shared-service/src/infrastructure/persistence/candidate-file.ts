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
import type { CandidateError, CandidateLimits, FileReference } from "./file-verification.js";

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

export class CandidateFiles {
  private readonly limits: CandidateLimits;
  private readonly candidates = new WeakMap<FileReference, CandidateState>();

  constructor(private readonly files: AtomicFilePort, limits: CandidateLimits = DEFAULT_CANDIDATE_LIMITS) {
    validateCandidateLimits(limits);
    this.limits = { ...limits };
  }

  async prepare(path: RuntimePath, input: Uint8Array): Promise<CandidatePreparation> {
    const failed = (error: CandidateError, candidate_state: CandidateCreationState): CandidatePreparation => ({
      status: CandidatePreparationStatus.Failed, path, candidate_state, error,
    });
    if (!validPath(path) || !(input instanceof Uint8Array) || input.length > this.limits.max_file_bytes) {
      return failed(candidateError("prepare", "invalid_candidate_input", WriteOutcome.NotStarted), CandidateCreationState.NotCreated);
    }
    const bytes = Buffer.from(input);
    const reference = Object.freeze({ path, byte_length: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    let handle: FileHandle;
    try {
      const created = await this.files.createExclusive(path);
      if (created.status === FileStatus.Fault) {
        return failed(candidateError("create", created.error.code, created.error.write_outcome, created.error),
          created.error.write_outcome === WriteOutcome.NotStarted ? CandidateCreationState.NotCreated : CandidateCreationState.Unknown);
      }
      handle = created.value;
    } catch {
      return failed(candidateError("create", "file_port_threw", WriteOutcome.Uncertain), CandidateCreationState.Unknown);
    }
    let error: CandidateError | null = null;
    let phase = "append";
    try {
      const written = await this.files.appendFull(handle, { expected_offset: 0, bytes });
      if (written.status === FileStatus.Fault) error = candidateError("append", written.error.code, written.error.write_outcome, written.error);
      else if (written.value.start_offset !== 0 || written.value.end_offset !== reference.byte_length) {
        error = candidateError("append", "offset_mismatch", WriteOutcome.Uncertain);
      } else {
        phase = "sync";
        const synced = await this.files.sync(handle);
        if (synced.status === FileStatus.Fault) error = candidateError("sync", synced.error.code, WriteOutcome.Uncertain, synced.error);
      }
    } catch {
      error = candidateError(phase, "file_port_threw", WriteOutcome.Uncertain);
    }
    const close_fault = await closeCandidateHandle(this.files, handle);
    if (close_fault) error = error
      ? { ...error, close_fault }
      : { ...candidateError("close", close_fault.code, WriteOutcome.Uncertain, close_fault), close_fault };
    if (error) return failed(error, CandidateCreationState.Created);
    const verified = await verifyCandidateFile(this.files, reference, this.limits);
    if (!verified.ok) return failed(verified.error, CandidateCreationState.Created);
    this.candidates.set(reference, CandidateState.Ready);
    return { status: CandidatePreparationStatus.Prepared, reference };
  }

  async publish(reference: FileReference, target_path: RuntimePath, mode: PublicationMode): Promise<CandidatePublication> {
    const result = (status: CandidatePublication["status"], error: CandidateError | null): CandidatePublication => ({ status, reference, target_path, error });
    const state = this.candidates.get(reference);
    if (state === CandidateState.Uncertain) return result(PublicationStatus.Uncertain, candidateError("publish", "publication_requires_reconciliation", WriteOutcome.Uncertain));
    if (state !== CandidateState.Ready) return result(PublicationStatus.Unchanged, candidateError("publish", "candidate_not_ready", WriteOutcome.NotStarted));
    const source = win32.normalize(reference.path);
    if (!validPath(target_path) || source.toLowerCase() === win32.normalize(target_path).toLowerCase()
      || win32.dirname(source) !== win32.dirname(win32.normalize(target_path))
      || (mode !== PublicationMode.CreateOnly && mode !== PublicationMode.ReplaceExisting)) {
      return result(PublicationStatus.Unchanged, candidateError("publish", "invalid_publication_target", WriteOutcome.NotStarted));
    }
    this.candidates.set(reference, CandidateState.Publishing);
    const before = await verifyCandidateFile(this.files, reference, this.limits);
    if (!before.ok) {
      this.candidates.set(reference, CandidateState.Invalid);
      return result(PublicationStatus.Unchanged, { ...before.error, phase: `pre_publish_${before.error.phase}` });
    }
    let publication: PublicationResult;
    try {
      publication = await this.files.publishPrepared({ source_path: reference.path, target_path, mode });
    } catch {
      this.candidates.set(reference, CandidateState.Uncertain);
      return result(PublicationStatus.Uncertain, candidateError("publish", "file_port_threw", WriteOutcome.Uncertain));
    }
    if (publication.status === PublicationStatus.Unchanged && publication.error?.write_outcome !== WriteOutcome.Uncertain) {
      this.candidates.set(reference, CandidateState.Ready);
      return result(PublicationStatus.Unchanged, candidateError("publish", publication.error?.code ?? "publication_unchanged", WriteOutcome.NotStarted, publication.error));
    }
    this.candidates.set(reference, CandidateState.Uncertain);
    if (publication.status !== PublicationStatus.Published || publication.error !== null) {
      return result(PublicationStatus.Uncertain, candidateError("publish", publication.error?.code ?? "publication_uncertain", WriteOutcome.Uncertain, publication.error));
    }
    const after = await verifyCandidateFile(this.files, { ...reference, path: target_path }, this.limits);
    if (!after.ok) return result(PublicationStatus.Uncertain, { ...after.error, phase: `post_publish_${after.error.phase}` });
    this.candidates.set(reference, CandidateState.Published);
    return result(PublicationStatus.Published, null);
  }
}
