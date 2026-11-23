import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Sha256, Uuid } from "../../../../contracts/src/common.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import type { AtomicFilePort, FileHandle, FileResult, PlatformFault, RuntimePath } from "../../ports/platform.js";
import type { JournalReplayErrorCode } from "./simulation-journal-replay.js";

export enum JournalSegmentKind { Closed = "closed", Active = "active" }
export enum JournalSegmentStatus { Complete = "complete", IncompleteTail = "incomplete_tail", Rejected = "rejected" }
export enum JournalReadPhase { Accept = "accept", Open = "open", Read = "read", Decode = "decode", Verify = "verify", Close = "close" }
export enum JournalReadCode {
  Busy = "busy", Stopped = "stopped", InvalidReference = "invalid_reference", BoundaryMismatch = "boundary_mismatch",
  OpenFailed = "open_failed", ReadFailed = "read_failed", CloseFailed = "close_failed", PortThrew = "port_threw",
  InvalidRead = "invalid_read", NoProgress = "no_progress", OffsetLimit = "offset_limit", LineLimit = "line_limit", FileLimit = "file_limit",
  InvalidRecord = "invalid_record", LengthMismatch = "length_mismatch", HashMismatch = "hash_mismatch", ClosedTail = "closed_tail",
}
const base = { path: Type.String({ minLength: 1 }), segment_id: Uuid, first_record_seq: PositiveInteger, prev_record_hash: Sha256 };
export const JournalSegmentReferenceSchema = Type.Union([
  Type.Object({ ...base, kind: Type.Literal(JournalSegmentKind.Closed), byte_length: NonNegativeInteger, sha256: Sha256,
    last_record_seq: PositiveInteger, last_record_hash: Sha256 }, { additionalProperties: false }),
  Type.Object({ ...base, kind: Type.Literal(JournalSegmentKind.Active) }, { additionalProperties: false }),
]);
export type JournalSegmentReference = Static<typeof JournalSegmentReferenceSchema>;
export interface JournalReadPort extends Pick<AtomicFilePort, "read" | "close"> {
  open(path: RuntimePath): Promise<FileResult<FileHandle>>;
  openJournalSegment?(path: RuntimePath): Promise<FileResult<FileHandle>>;
}
export function openJournalRange(files: JournalReadPort, path: string, closed: boolean) {
  return closed && files.openJournalSegment ? files.openJournalSegment(path) : files.open(path);
}
export type JournalReadError = Readonly<{
  phase: JournalReadPhase; code: JournalReadCode; message: string; replay_code: JournalReplayErrorCode | null;
  platform_fault: PlatformFault | null; close_fault: PlatformFault | null;
}>;
export type JournalSegmentSummary = Readonly<{
  path: string; segment_id: string; observed_bytes: number; valid_prefix_bytes: number; file_sha256: string | null;
  tail: Readonly<{ offset: number; byte_length: number; sha256: string }> | null;
  last_verified_boundary: DurableReceipt | null;
}>;
export type JournalSegmentResult =
  | Readonly<{ status: JournalSegmentStatus.Complete; summary: JournalSegmentSummary; error: null }>
  | Readonly<{ status: JournalSegmentStatus.IncompleteTail; summary: JournalSegmentSummary; error: null }>
  | Readonly<{ status: JournalSegmentStatus.Rejected; summary: JournalSegmentSummary | null; error: JournalReadError }>;
export type JournalReadLimits = Readonly<{ read_chunk_bytes: number; max_line_bytes: number }>;
export const DEFAULT_JOURNAL_READ_LIMITS: JournalReadLimits = { read_chunk_bytes: 65536, max_line_bytes: 1048576 };
export function journalReadError(phase: JournalReadPhase, code: JournalReadCode, message: string,
  platform_fault: PlatformFault | null = null): JournalReadError {
  return { phase, code, message, platform_fault, close_fault: null, replay_code: null };
}
export class JournalReadFailure extends Error {
  constructor(readonly detail: JournalReadError) { super(detail.message); this.name = "JournalReadFailure"; }
}
