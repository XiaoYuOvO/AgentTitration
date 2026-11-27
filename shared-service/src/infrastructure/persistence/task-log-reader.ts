import { EntityKind, Uuid } from "../../../../contracts/src/common.js";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
import type { TaskLogEntry } from "../../../../contracts/src/task-log.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";
import { FileStatus } from "../../ports/platform.js";
import type { FileHandle, PlatformFault } from "../../ports/platform.js";
import { GENESIS_HASH, validateBoundary } from "./journal-codec.js";
import type { JournalBoundary, JournalCodec, RecordData } from "./journal-codec.js";
import { JournalReadCode, JournalReadFailure, JournalReadPhase, journalReadError, openJournalRange } from "./journal-segment-types.js";
import type { JournalReadError, JournalReadPort } from "./journal-segment-types.js";
import { createSimulationJournalCodec } from "./simulation-journal-codec.js";
import { TaskLogLineReader } from "./task-log-lines.js";
import { DEFAULT_TASK_LOG_LIMITS, requireTaskLog as check, validateTaskLogLimits, validateTaskLogSnapshot } from "./task-log-types.js";
import type { TaskLogLimits, TaskLogPage, TaskLogPosition, TaskLogRange, TaskLogSnapshot } from "./task-log-types.js";

const validTask = createValidator(Uuid), itemsByteLimit = 1048576 - 8192;
type Position = { range_index: number; byte_offset: number; previous: JournalBoundary };
type Page<T> = { items: T[]; project: (row: RecordData) => T | null; position: Position; scanned: number; scanned_bytes: number; output_bytes: number; stopped: boolean };
function taskChange(value: unknown, id: string): boolean {
  return value !== null && typeof value === "object" && "entity_kind" in value && value.entity_kind === EntityKind.Task
    && "entity_id" in value && typeof value.entity_id === "string" && value.entity_id.toLowerCase() === id;
}
function matches(record: RecordData, id: string): boolean {
  return record.correlation.task_id?.toLowerCase() === id || ("changes" in record.payload && Array.isArray(record.payload.changes)
    && record.payload.changes.some((change: unknown) => taskChange(change, id)));
}
function metadata(record: RecordData, task_id: string): TaskLogEntry {
  const { schema_version, record_seq, event_id, event_type, recorded_at, service_instance_id, segment_id, correlation, prev_record_hash, record_hash } = record;
  return { schema_version, task_id, record_seq, event_id, event_type, recorded_at, service_instance_id, segment_id, correlation, prev_record_hash, record_hash };
}
function readError(cause: unknown): JournalReadError {
  return cause instanceof JournalReadFailure ? cause.detail : journalReadError(JournalReadPhase.Read, JournalReadCode.PortThrew,
    cause instanceof Error ? cause.message : "Task log file operation threw.");
}
export class TaskLogReader {
  private readonly snapshot: TaskLogSnapshot;
  private readonly limits: TaskLogLimits;
  constructor(private readonly files: JournalReadPort, snapshot: TaskLogSnapshot, limits: TaskLogLimits = DEFAULT_TASK_LOG_LIMITS,
    private readonly codec: JournalCodec = createSimulationJournalCodec()) {
    validateTaskLogSnapshot(snapshot); validateTaskLogLimits(limits);
    this.snapshot = immutableCopy(snapshot); this.limits = immutableCopy(limits);
  }
  async read(input: Readonly<{ task_id: string; limit?: number; position?: TaskLogPosition }>): Promise<TaskLogPage> {
    check(validTask(input.task_id).valid, "Invalid task log task identity.");
    const task_id = input.task_id.toLowerCase();
    return this.project(input, row => matches(row, task_id) ? metadata(row, task_id) : null);
  }
  async project<T>(input: Readonly<{ limit?: number; position?: TaskLogPosition }>, project: (row: RecordData) => T | null) {
    const limit = input.limit ?? Math.min(50, this.limits.page_max);
    check(Number.isSafeInteger(limit) && limit > 0 && limit <= this.limits.page_max, "Invalid task log page limit.");
    const start = input.position ?? { range_index: 0, byte_offset: 0, previous: this.snapshot.baseline ?? { record_seq: 0, record_hash: GENESIS_HASH } };
    this.validatePosition(start);
    const page: Page<T> = { items: [], project, position: { ...start, previous: { ...start.previous } }, scanned: 0, scanned_bytes: 0, output_bytes: 0, stopped: false };
    while (page.position.range_index < this.snapshot.ranges.length && !this.full(page, limit)) {
      const range = this.snapshot.ranges[page.position.range_index]!;
      if (page.position.byte_offset === range.byte_length) this.advance(page, range);
      else await this.readRange(page, range, limit);
    }
    return immutableCopy({ items: page.items, through_record_seq: this.snapshot.through.record_seq, through_record_hash: this.snapshot.through.record_hash,
      next_position: page.position.range_index === this.snapshot.ranges.length ? null : page.position });
  }
  private validatePosition(position: TaskLogPosition): void {
    check(Number.isSafeInteger(position.range_index) && position.range_index >= 0 && position.range_index <= this.snapshot.ranges.length, "Invalid task log range position.");
    check(Number.isSafeInteger(position.byte_offset) && position.byte_offset >= 0, "Invalid task log byte position."); validateBoundary(position.previous);
    const range = this.snapshot.ranges[position.range_index];
    if (!range) {
      check(position.byte_offset === 0 && position.previous.record_seq === this.snapshot.through.record_seq && position.previous.record_hash === this.snapshot.through.record_hash, "Invalid task log end position.");
      return;
    }
    check(position.byte_offset <= range.byte_length && position.previous.record_seq >= range.first_record_seq - 1 && position.previous.record_seq <= range.last_record_seq, "Task log position is outside its range.");
    if (position.byte_offset === 0) check(position.previous.record_seq === range.first_record_seq - 1 && position.previous.record_hash === range.prev_record_hash, "Task log starting boundary mismatch.");
  }
  private full<T>(page: Page<T>, limit: number): boolean { return page.stopped || page.items.length >= limit || page.scanned >= this.limits.scan_records || page.scanned_bytes >= this.limits.scan_bytes; }
  private advance<T>(page: Page<T>, range: TaskLogRange): void {
    check(page.position.previous.record_seq === range.last_record_seq && page.position.previous.record_hash === range.last_record_hash,
      "Task log range end mismatch.", JournalReadPhase.Verify, JournalReadCode.BoundaryMismatch);
    page.position.range_index++; page.position.byte_offset = 0;
  }
  private async readRange<T>(page: Page<T>, range: TaskLogRange, limit: number): Promise<void> {
    const opened = await openJournalRange(this.files, range.path, range.sha256 !== undefined);
    if (opened.status === FileStatus.Fault) throw new JournalReadFailure(journalReadError(JournalReadPhase.Open, JournalReadCode.OpenFailed, "Task log open failed.", opened.error));
    let failure: JournalReadError | null = null;
    try {
      const lines = new TaskLogLineReader(this.files, opened.value, page.position.byte_offset, range.byte_length, this.limits);
      while (page.position.byte_offset < range.byte_length && !this.full(page, limit)) {
        const line = await lines.next(); check(line !== null, "Task log ended before its boundary.", JournalReadPhase.Read, JournalReadCode.LengthMismatch);
        this.consume(page, range, line);
      }
      if (page.position.byte_offset === range.byte_length) this.advance(page, range);
    } catch (cause) { failure = readError(cause); }
    const close_fault = await this.close(opened.value);
    if (close_fault) failure = { ...(failure ?? journalReadError(JournalReadPhase.Close, JournalReadCode.CloseFailed, "Task log close failed.", close_fault)), close_fault };
    if (failure) throw new JournalReadFailure(failure);
  }
  private consume<T>(page: Page<T>, range: TaskLogRange, line: Uint8Array): void {
    if (page.scanned_bytes + line.byteLength > this.limits.scan_bytes) { page.stopped = true; return; }
    let record: RecordData;
    try { record = this.codec.verifyLine(line, page.position.previous); }
    catch (cause) { throw new JournalReadFailure(journalReadError(JournalReadPhase.Decode, JournalReadCode.InvalidRecord, cause instanceof Error ? cause.message : "Invalid task log record.")); }
    check(record.segment_id === range.segment_id && record.record_seq <= range.last_record_seq, "Task log segment identity mismatch.", JournalReadPhase.Verify, JournalReadCode.BoundaryMismatch);
    const entry = page.project(record);
    if (entry !== null) {
      const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (page.output_bytes + bytes > itemsByteLimit) { page.stopped = true; return; }
      page.items.push(entry); page.output_bytes += bytes;
    }
    page.position.byte_offset += line.byteLength; page.position.previous = { record_seq: record.record_seq, record_hash: record.record_hash };
    page.scanned++; page.scanned_bytes += line.byteLength;
  }
  private async close(handle: FileHandle): Promise<PlatformFault | null> {
    try { const result = await this.files.close(handle); return result.status === FileStatus.Fault ? result.error : null; }
    catch (cause) { return { operation: JournalReadPhase.Close, phase: JournalReadPhase.Close, code: JournalReadCode.PortThrew, platform_code: null,
      message: cause instanceof Error ? cause.message : "Task log close threw.", write_outcome: WriteOutcome.NotStarted }; }
  }
}
