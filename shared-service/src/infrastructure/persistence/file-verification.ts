import { createHash } from "node:crypto";
import type { AtomicFilePort, FileHandle, PlatformFault, RuntimePath } from "../../ports/platform.js";

export type FileReference = Readonly<{ path: RuntimePath; byte_length: number; sha256: string }>;
export type CandidateLimits = Readonly<{ max_file_bytes: number; read_chunk_bytes: number }>;
export const DEFAULT_CANDIDATE_LIMITS: CandidateLimits = { max_file_bytes: 16_777_216, read_chunk_bytes: 65_536 };
export type CandidateError = Readonly<{
  phase: string;
  code: string;
  write_outcome: "not_started" | "uncertain";
  platform_fault: PlatformFault | null;
  close_fault: PlatformFault | null;
}>;
export type FileVerification = Readonly<{ ok: true }> | Readonly<{ ok: false; error: CandidateError }>;

export function candidateError(phase: string, code: string, write_outcome: "not_started" | "uncertain", platform_fault: PlatformFault | null = null): CandidateError {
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
    return closed.status === "fault" ? closed.error : null;
  } catch {
    return { operation: "close", phase: "close", code: "file_port_threw", platform_code: null, message: "File close threw.", write_outcome: "uncertain" };
  }
}

async function checkContents(files: AtomicFilePort, handle: FileHandle, reference: FileReference, limits: CandidateLimits): Promise<FileVerification> {
  const hash = createHash("sha256");
  let offset = 0;
  for (;;) {
    const max_bytes = Math.min(limits.read_chunk_bytes, reference.byte_length - offset + 1);
    const read = await files.read(handle, { offset, max_bytes });
    if (read.status === "fault") return { ok: false, error: candidateError("read", read.error.code, "uncertain", read.error) };
    const { bytes, eof } = read.value;
    if (!(bytes instanceof Uint8Array) || typeof eof !== "boolean" || bytes.length > max_bytes) {
      return { ok: false, error: candidateError("read", "invalid_read_result", "uncertain") };
    }
    offset += bytes.length;
    if (offset > reference.byte_length) return { ok: false, error: candidateError("verify", "length_mismatch", "uncertain") };
    hash.update(bytes);
    if (eof) {
      if (offset !== reference.byte_length) return { ok: false, error: candidateError("verify", "length_mismatch", "uncertain") };
      return hash.digest("hex") === reference.sha256
        ? { ok: true }
        : { ok: false, error: candidateError("verify", "hash_mismatch", "uncertain") };
    }
    if (bytes.length === 0) return { ok: false, error: candidateError("read", "no_read_progress", "uncertain") };
  }
}

export async function verifyCandidateFile(files: AtomicFilePort, reference: FileReference, limits: CandidateLimits): Promise<FileVerification> {
  validateCandidateLimits(limits);
  if (!Number.isSafeInteger(reference.byte_length) || reference.byte_length < 0 || reference.byte_length > limits.max_file_bytes
    || typeof reference.sha256 !== "string" || reference.sha256.length !== 64 || /[^0-9a-f]/.test(reference.sha256)) {
    return { ok: false, error: candidateError("verify", "invalid_reference", "not_started") };
  }
  let handle: FileHandle;
  try {
    const opened = await files.openExisting(reference.path, "read");
    if (opened.status === "fault") return { ok: false, error: candidateError("open", opened.error.code, "uncertain", opened.error) };
    handle = opened.value;
  } catch {
    return { ok: false, error: candidateError("open", "file_port_threw", "uncertain") };
  }
  let result: FileVerification;
  try {
    result = await checkContents(files, handle, reference, limits);
  } catch {
    result = { ok: false, error: candidateError("read", "file_port_threw", "uncertain") };
  }
  const close_fault = await closeCandidateHandle(files, handle);
  if (close_fault) {
    return { ok: false, error: result.ok
      ? { ...candidateError("close", close_fault.code, "uncertain", close_fault), close_fault }
      : { ...result.error, close_fault } };
  }
  return result;
}
