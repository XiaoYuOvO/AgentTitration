import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { FileStatus } from "../../ports/platform.js";
import type { FileHandle, PlatformFault } from "../../ports/platform.js";
import { JournalReadCode, JournalReadFailure, JournalReadPhase, journalReadError } from "./journal-segment-types.js";
import type { JournalReadError, JournalReadPort } from "./journal-segment-types.js";
import { PUBLICATION_FILE_LIMIT, PublicationReadFailure } from "./publication-types.js";
import { FileSessionErrorCode, FileSessionOp } from "../platform/file-session-protocol.js";

function caught(cause: unknown, phase: JournalReadPhase): JournalReadError {
  return cause instanceof JournalReadFailure ? cause.detail : journalReadError(phase, JournalReadCode.PortThrew,
    cause instanceof Error ? cause.message : "Publication file operation threw.");
}
async function collect(files: JournalReadPort, handle: FileHandle, limit: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  for (;;) {
    const max_bytes = Math.min(65536, limit - offset + 1);
    const result = await files.read(handle, { offset, max_bytes });
    if (result.status === FileStatus.Fault) throw new JournalReadFailure(journalReadError(JournalReadPhase.Read, JournalReadCode.ReadFailed, "Publication file read failed.", result.error));
    const { bytes, eof } = result.value;
    if (bytes.byteLength > max_bytes) throw new JournalReadFailure(journalReadError(JournalReadPhase.Read, JournalReadCode.InvalidRead, "Publication read exceeds its requested limit."));
    if (bytes.byteLength === 0 && !eof) throw new JournalReadFailure(journalReadError(JournalReadPhase.Read, JournalReadCode.NoProgress, "Publication read made no progress."));
    if (offset + bytes.byteLength > limit) throw new JournalReadFailure(journalReadError(JournalReadPhase.Read, JournalReadCode.FileLimit, "Publication file exceeds its byte limit."));
    chunks.push(bytes); offset += bytes.byteLength;
    if (eof) return Buffer.concat(chunks, offset);
  }
}
async function close(files: JournalReadPort, handle: FileHandle): Promise<PlatformFault | null> {
  try {
    const result = await files.close(handle);
    return result.status === FileStatus.Fault ? result.error : null;
  } catch (cause) {
    return { operation: JournalReadPhase.Close, phase: JournalReadPhase.Close, code: JournalReadCode.PortThrew,
      platform_code: null, message: cause instanceof Error ? cause.message : "Publication file close threw.", write_outcome: WriteOutcome.NotStarted };
  }
}
export async function withPublicationFile<T>(files: JournalReadPort, path: string, read: (handle: FileHandle) => Promise<T>): Promise<T> {
  let handle: FileHandle;
  try {
    const opened = await files.open(path);
    if (opened.status === FileStatus.Fault) throw new JournalReadFailure(journalReadError(JournalReadPhase.Open, JournalReadCode.OpenFailed, "Publication file open failed.", opened.error));
    handle = opened.value;
  } catch (cause) { throw new JournalReadFailure(caught(cause, JournalReadPhase.Open)); }
  let result: { value: T; error: null } | { value: null; error: JournalReadError };
  let publicationFailure: PublicationReadFailure | undefined;
  try { result = { value: await read(handle), error: null }; }
  catch (cause) {
    if (cause instanceof PublicationReadFailure) publicationFailure = cause;
    result = { value: null, error: caught(cause, JournalReadPhase.Read) };
  }
  const close_fault = await close(files, handle);
  if (publicationFailure) {
    if (!close_fault) throw publicationFailure;
    throw new PublicationReadFailure(publicationFailure.code, publicationFailure.message, {
      ...(publicationFailure.detail ?? journalReadError(JournalReadPhase.Decode, JournalReadCode.InvalidRecord, publicationFailure.message)), close_fault });
  }
  if (close_fault) throw new JournalReadFailure({ ...(result.error ?? journalReadError(JournalReadPhase.Close,
    JournalReadCode.CloseFailed, "Publication file could not be closed.", close_fault)), close_fault });
  if (result.error !== null) throw new JournalReadFailure(result.error);
  return result.value;
}
export async function readPublicationFile(files: JournalReadPort, path: string, limit: number = PUBLICATION_FILE_LIMIT): Promise<Buffer> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > PUBLICATION_FILE_LIMIT) {
    throw new JournalReadFailure(journalReadError(JournalReadPhase.Accept, JournalReadCode.InvalidReference, "Invalid publication file byte limit."));
  }
  return readBoundedFile(files, path, limit);
}
export async function readBoundedFile(files: JournalReadPort, path: string, limit: number): Promise<Buffer> {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("Invalid file byte limit.");
  return withPublicationFile(files, path, handle => collect(files, handle, limit));
}
export function isFileMissingOnOpen(detail: JournalReadError): boolean {
  const { platform_fault: fault } = detail;
  return detail.phase === JournalReadPhase.Open && detail.code === JournalReadCode.OpenFailed
    && detail.close_fault === null && fault?.platform_code === "ENOENT"
    && fault.code === FileSessionErrorCode.PlatformError
    && fault.operation === FileSessionOp.Open
    && fault.phase === FileSessionOp.Open
    && fault.write_outcome === WriteOutcome.NotStarted;
}
export function isPublicationFileMissing(cause: unknown): boolean {
  return cause instanceof JournalReadFailure && isFileMissingOnOpen(cause.detail);
}
