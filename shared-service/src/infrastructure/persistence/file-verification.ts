import { WriteOutcome } from "../../../../contracts/src/journal.js";
export enum CandidateErrorCode {
  InvalidCandidateInput = "invalid_candidate_input",
  FilePortThrew = "file_port_threw",
  OffsetMismatch = "offset_mismatch",
  PublicationRequiresReconciliation = "publication_requires_reconciliation",
  CandidateNotReady = "candidate_not_ready",
  InvalidPublicationTarget = "invalid_publication_target",
  PublicationUnchanged = "publication_unchanged",
  PublicationUncertain = "publication_uncertain",
  InvalidReadResult = "invalid_read_result",
  LengthMismatch = "length_mismatch",
  HashMismatch = "hash_mismatch",
  NoReadProgress = "no_read_progress",
  InvalidReference = "invalid_reference",
}
import { FileStatus, FileOpenMode } from "../../ports/platform.js";
import { createHash } from "node:crypto";
import type { AtomicFilePort, FileHandle, PlatformFault, RuntimePath } from "../../ports/platform.js";

export type FileReference = Readonly<{ path: RuntimePath; byte_length: number; sha256: string }>;
export type CandidateLimits = Readonly<{ max_file_bytes: number; read_chunk_bytes: number }>;
export const DEFAULT_CANDIDATE_LIMITS: CandidateLimits = { max_file_bytes: 16_777_216, read_chunk_bytes: 65_536 };
export type CandidateError = Readonly<{
  phase: string;
  code: string;
  write_outcome: WriteOutcome.NotStarted | WriteOutcome.Uncertain;
  platform_fault: PlatformFault | null;
  close_fault: PlatformFault | null;
}>;
export type FileVerification = Readonly<{ ok: true }> | Readonly<{ ok: false; error: CandidateError }>;

export function candidateError(phase: string, code: string, write_outcome: WriteOutcome.NotStarted | WriteOutcome.Uncertain, platform_fault: PlatformFault | null = null): CandidateError {
  return { phase, code, write_outcome, platform_fault, close_fault: null };
}

export function validateCandidateLimits(limits: CandidateLimits): void {
  if (!Number.isSafeInteger(limits.max_file_bytes) || limits.max_file_bytes < 1 || limits.max_file_bytes >= Number.MAX_SAFE_INTEGER
    || !Number.isSafeInteger(limits.read_chunk_bytes) || limits.read_chunk_bytes < 1 || limits.read_chunk_bytes > 1_048_576) {
    throw new Error("Invalid candidate file limits.");
  }
}

export async function closeCandidateHandle(files: AtomicFilePort, handle: FileHandle): Promise<PlatformFault | null> {
  try {
    const closed = await files.close(handle);
    return closed.status === FileStatus.Fault ? closed.error : null;
  } catch {
    return { operation: "close", phase: "close", code: CandidateErrorCode.FilePortThrew, platform_code: null, message: "File close threw.", write_outcome: WriteOutcome.Uncertain };
  }
}

async function checkContents(files: AtomicFilePort, handle: FileHandle, reference: FileReference, limits: CandidateLimits): Promise<FileVerification> {
  const hash = createHash("sha256");
  let offset = 0;
  for (;;) {
    const max_bytes = Math.min(limits.read_chunk_bytes, reference.byte_length - offset + 1);
    const read = await files.read(handle, { offset, max_bytes });
    if (read.status === FileStatus.Fault) return { ok: false, error: candidateError("read", read.error.code, WriteOutcome.Uncertain, read.error) };
    const { bytes, eof } = read.value;
    if (!(bytes instanceof Uint8Array) || typeof eof !== "boolean" || bytes.length > max_bytes) {
      return { ok: false, error: candidateError("read", CandidateErrorCode.InvalidReadResult, WriteOutcome.Uncertain) };
    }
    offset += bytes.length;
    if (offset > reference.byte_length) return { ok: false, error: candidateError("verify", CandidateErrorCode.LengthMismatch, WriteOutcome.Uncertain) };
    hash.update(bytes);
    if (eof) {
      if (offset !== reference.byte_length) return { ok: false, error: candidateError("verify", CandidateErrorCode.LengthMismatch, WriteOutcome.Uncertain) };
      return hash.digest("hex") === reference.sha256
        ? { ok: true }
        : { ok: false, error: candidateError("verify", CandidateErrorCode.HashMismatch, WriteOutcome.Uncertain) };
    }
    if (bytes.length === 0) return { ok: false, error: candidateError("read", CandidateErrorCode.NoReadProgress, WriteOutcome.Uncertain) };
  }
}

export async function verifyCandidateFile(files: AtomicFilePort, reference: FileReference, limits: CandidateLimits): Promise<FileVerification> {
  validateCandidateLimits(limits);
  if (!Number.isSafeInteger(reference.byte_length) || reference.byte_length < 0 || reference.byte_length > limits.max_file_bytes
    || typeof reference.sha256 !== "string" || reference.sha256.length !== 64 || /[^0-9a-f]/.test(reference.sha256)) {
    return { ok: false, error: candidateError("verify", CandidateErrorCode.InvalidReference, WriteOutcome.NotStarted) };
  }
  let handle: FileHandle;
  try {
    const opened = await files.openExisting(reference.path, FileOpenMode.Read);
    if (opened.status === FileStatus.Fault) return { ok: false, error: candidateError("open", opened.error.code, WriteOutcome.Uncertain, opened.error) };
    handle = opened.value;
  } catch {
    return { ok: false, error: candidateError("open", CandidateErrorCode.FilePortThrew, WriteOutcome.Uncertain) };
  }
  let result: FileVerification;
  try {
    result = await checkContents(files, handle, reference, limits);
  } catch {
    result = { ok: false, error: candidateError("read", CandidateErrorCode.FilePortThrew, WriteOutcome.Uncertain) };
  }
  const close_fault = await closeCandidateHandle(files, handle);
  if (close_fault) {
    return { ok: false, error: result.ok
      ? { ...candidateError("close", close_fault.code, WriteOutcome.Uncertain, close_fault), close_fault }
      : { ...result.error, close_fault } };
  }
  return result;
}
