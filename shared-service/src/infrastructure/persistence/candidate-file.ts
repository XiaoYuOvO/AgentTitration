import { createHash } from "node:crypto";
import { win32 } from "node:path";
import type { AtomicFilePort, FileHandle, PublicationResult, RuntimePath } from "../../ports/platform.js";
import { candidateError, closeCandidateHandle, DEFAULT_CANDIDATE_LIMITS, validateCandidateLimits, verifyCandidateFile } from "./file-verification.js";
import type { CandidateError, CandidateLimits, FileReference } from "./file-verification.js";

export type CandidatePreparation =
  | Readonly<{ status: "prepared"; reference: FileReference }>
  | Readonly<{ status: "failed"; path: RuntimePath; candidate_state: "not_created" | "created" | "unknown"; error: CandidateError }>;
export type CandidatePublication = Readonly<{
  status: "published" | "unchanged" | "uncertain";
  reference: FileReference;
  target_path: RuntimePath;
  error: CandidateError | null;
}>;

function validPath(path: RuntimePath): boolean {
  return typeof path === "string" && path.length > 0 && !path.includes("\0");
}

export class CandidateFiles {
  private readonly limits: CandidateLimits;
  private readonly candidates = new WeakMap<FileReference, "ready" | "publishing" | "published" | "invalid" | "uncertain">();

  constructor(private readonly files: AtomicFilePort, limits: CandidateLimits = DEFAULT_CANDIDATE_LIMITS) {
    validateCandidateLimits(limits);
    this.limits = { ...limits };
  }

  async prepare(path: RuntimePath, input: Uint8Array): Promise<CandidatePreparation> {
    const failed = (error: CandidateError, candidate_state: "not_created" | "created" | "unknown"): CandidatePreparation => ({
      status: "failed", path, candidate_state, error,
    });
    if (!validPath(path) || !(input instanceof Uint8Array) || input.length > this.limits.max_file_bytes) {
      return failed(candidateError("prepare", "invalid_candidate_input", "not_started"), "not_created");
    }
    const bytes = Buffer.from(input);
    const reference = Object.freeze({ path, byte_length: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    let handle: FileHandle;
    try {
      const created = await this.files.createExclusive(path);
      if (created.status === "fault") {
        return failed(candidateError("create", created.error.code, created.error.write_outcome, created.error),
          created.error.write_outcome === "not_started" ? "not_created" : "unknown");
      }
      handle = created.value;
    } catch {
      return failed(candidateError("create", "file_port_threw", "uncertain"), "unknown");
    }
    let error: CandidateError | null = null;
    let phase = "append";
    try {
      const written = await this.files.appendFull(handle, { expected_offset: 0, bytes });
      if (written.status === "fault") error = candidateError("append", written.error.code, written.error.write_outcome, written.error);
      else if (written.value.start_offset !== 0 || written.value.end_offset !== reference.byte_length) {
        error = candidateError("append", "offset_mismatch", "uncertain");
      } else {
        phase = "sync";
        const synced = await this.files.sync(handle);
        if (synced.status === "fault") error = candidateError("sync", synced.error.code, "uncertain", synced.error);
      }
    } catch {
      error = candidateError(phase, "file_port_threw", "uncertain");
    }
    const close_fault = await closeCandidateHandle(this.files, handle);
    if (close_fault) error = error
      ? { ...error, close_fault }
      : { ...candidateError("close", close_fault.code, "uncertain", close_fault), close_fault };
    if (error) return failed(error, "created");
    const verified = await verifyCandidateFile(this.files, reference, this.limits);
    if (!verified.ok) return failed(verified.error, "created");
    this.candidates.set(reference, "ready");
    return { status: "prepared", reference };
  }

  async publish(reference: FileReference, target_path: RuntimePath, mode: "create_only" | "replace_existing"): Promise<CandidatePublication> {
    const result = (status: CandidatePublication["status"], error: CandidateError | null): CandidatePublication => ({ status, reference, target_path, error });
    const state = this.candidates.get(reference);
    if (state === "uncertain") return result("uncertain", candidateError("publish", "publication_requires_reconciliation", "uncertain"));
    if (state !== "ready") return result("unchanged", candidateError("publish", "candidate_not_ready", "not_started"));
    const source = win32.normalize(reference.path);
    if (!validPath(target_path) || source.toLowerCase() === win32.normalize(target_path).toLowerCase()
      || win32.dirname(source) !== win32.dirname(win32.normalize(target_path))
      || (mode !== "create_only" && mode !== "replace_existing")) {
      return result("unchanged", candidateError("publish", "invalid_publication_target", "not_started"));
    }
    this.candidates.set(reference, "publishing");
    const before = await verifyCandidateFile(this.files, reference, this.limits);
    if (!before.ok) {
      this.candidates.set(reference, "invalid");
      return result("unchanged", { ...before.error, phase: `pre_publish_${before.error.phase}` });
    }
    let publication: PublicationResult;
    try {
      publication = await this.files.publishPrepared({ source_path: reference.path, target_path, mode });
    } catch {
      this.candidates.set(reference, "uncertain");
      return result("uncertain", candidateError("publish", "file_port_threw", "uncertain"));
    }
    if (publication.status === "unchanged" && publication.error?.write_outcome !== "uncertain") {
      this.candidates.set(reference, "ready");
      return result("unchanged", candidateError("publish", publication.error?.code ?? "publication_unchanged", "not_started", publication.error));
    }
    this.candidates.set(reference, "uncertain");
    if (publication.status !== "published" || publication.error !== null) {
      return result("uncertain", candidateError("publish", publication.error?.code ?? "publication_uncertain", "uncertain", publication.error));
    }
    const after = await verifyCandidateFile(this.files, { ...reference, path: target_path }, this.limits);
    if (!after.ok) return result("uncertain", { ...after.error, phase: `post_publish_${after.error.phase}` });
    this.candidates.set(reference, "published");
    return result("published", null);
  }
}
