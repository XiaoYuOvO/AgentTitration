import type { TaskLogEntry } from "../../../../contracts/src/task-log.js";
import type { JournalBoundary } from "./journal-codec.js";
import { GENESIS_HASH, validateBoundary } from "./journal-codec.js";
import { JournalReadCode, JournalReadFailure, JournalReadPhase, journalReadError } from "./journal-segment-types.js";

export type TaskLogRange = Readonly<{ path: string; segment_id: string; byte_length: number; sha256?: string; first_record_seq: number;
  prev_record_hash: string; last_record_seq: number; last_record_hash: string }>;
export type TaskLogSnapshot = Readonly<{ ranges: readonly TaskLogRange[]; baseline?: JournalBoundary; through: JournalBoundary }>;
export type TaskLogPosition = Readonly<{ range_index: number; byte_offset: number; archive_index?: number; previous: JournalBoundary }>;
export type TaskLogPage = Readonly<{ items: readonly TaskLogEntry[]; through_record_seq: number; through_record_hash: string; next_position: TaskLogPosition | null }>;
export type TaskLogLimits = Readonly<{ page_max: number; scan_records: number; scan_bytes: number; read_chunk_bytes: number; max_line_bytes: number }>;
export const DEFAULT_TASK_LOG_LIMITS: TaskLogLimits = Object.freeze({ page_max: 200, scan_records: 1000,
  scan_bytes: 4194304, read_chunk_bytes: 65536, max_line_bytes: 1048576 });
export function requireTaskLog(condition: boolean, message: string, phase = JournalReadPhase.Accept, code = JournalReadCode.InvalidReference): asserts condition {
  if (!condition) throw new JournalReadFailure(journalReadError(phase, code, message));
}
export function validateTaskLogSnapshot(snapshot: TaskLogSnapshot): void {
  let previous: JournalBoundary = snapshot.baseline ?? { record_seq: 0, record_hash: GENESIS_HASH };
  validateBoundary(previous);
  for (const range of snapshot.ranges) {
    validateBoundary({ record_seq: range.last_record_seq, record_hash: range.last_record_hash });
    requireTaskLog(Number.isSafeInteger(range.byte_length) && range.byte_length >= 0, "Invalid task log file length.");
    requireTaskLog(range.first_record_seq === previous.record_seq + 1 && range.prev_record_hash === previous.record_hash, "Task log ranges are discontinuous.");
    requireTaskLog(range.last_record_seq >= previous.record_seq && (range.byte_length === 0) === (range.last_record_seq === previous.record_seq), "Invalid task log range boundary.");
    if (range.byte_length === 0) requireTaskLog(range.last_record_hash === previous.record_hash, "Empty task log range changed its boundary.");
    previous = { record_seq: range.last_record_seq, record_hash: range.last_record_hash };
  }
  validateBoundary(snapshot.through);
  requireTaskLog(previous.record_seq === snapshot.through.record_seq && previous.record_hash === snapshot.through.record_hash, "Task log snapshot boundary mismatch.");
}
export function validateTaskLogLimits(limits: TaskLogLimits): void {
  requireTaskLog(Object.values(limits).every(value => Number.isSafeInteger(value) && value > 0), "Invalid task log limits.");
  requireTaskLog(limits.read_chunk_bytes <= 65536 && limits.max_line_bytes <= 1048576 && limits.scan_bytes >= limits.max_line_bytes, "Invalid task log byte limits.");
  requireTaskLog(limits.scan_records <= 1000 && limits.scan_bytes <= 4194304, "Task log scan limits exceed their bounds.");
}
