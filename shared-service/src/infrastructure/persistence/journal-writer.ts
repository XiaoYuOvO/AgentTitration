import { randomUUID } from "node:crypto";
import type { DurableReceipt, FactDraft, StorageFault, WriteResult } from "../../../../contracts/src/journal.js";
import type { AtomicFilePort, FileHandle } from "../../ports/platform.js";
import type { AuthoritativeFactPort } from "../../ports/storage.js";
import { GENESIS_HASH, JournalCodec, validateBoundary } from "./journal-codec.js";

export type JournalWriterOptions = Readonly<{
  files: AtomicFilePort;
  handle: FileHandle;
  codec: JournalCodec;
  service_instance_id: string;
  segment_id: string;
  initial_offset: number;
  last_durable_boundary: DurableReceipt | null;
  storage_epoch: number;
  max_pending?: number;
  event_id?: () => string;
  recorded_at?: () => string;
}>;

export class JournalWriter implements AuthoritativeFactPort {
  private readonly options: JournalWriterOptions;
  private readonly maxPending: number;
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private offset: number;
  private epoch: number;
  private boundary: DurableReceipt | null;
  private fault: StorageFault | null = null;

  constructor(options: JournalWriterOptions) {
    this.options = { ...options };
    this.offset = options.initial_offset;
    this.epoch = options.storage_epoch;
    this.boundary = options.last_durable_boundary ? { ...options.last_durable_boundary } : null;
    this.maxPending = options.max_pending ?? 128;
    if (!Number.isSafeInteger(this.offset) || this.offset < 0
      || !Number.isSafeInteger(this.epoch) || this.epoch < 1 || this.epoch === Number.MAX_SAFE_INTEGER
      || !Number.isSafeInteger(this.maxPending) || this.maxPending < 1) {
      throw new Error("Invalid journal writer limits or position.");
    }
    validateBoundary(this.boundary ?? { record_seq: 0, record_hash: GENESIS_HASH });
  }

  status(): Readonly<{ storage_epoch: number; fault: StorageFault | null; last_durable_boundary: DurableReceipt | null }> {
    return { storage_epoch: this.epoch, fault: this.fault, last_durable_boundary: this.boundary };
  }

  recordFact(draft: FactDraft): Promise<WriteResult> {
    if (this.fault) return Promise.resolve(this.fault);
    if (this.pending >= this.maxPending) return Promise.resolve(this.rejected("Journal pending limit exceeded."));
    let snapshot: unknown;
    try {
      snapshot = this.options.codec.snapshotDraft(draft);
    } catch (error) {
      return Promise.resolve(this.rejected(error instanceof Error ? error.message : "Invalid journal draft."));
    }
    this.pending += 1;
    const result = this.tail.then(() => this.append(snapshot));
    this.tail = result.then(() => { this.pending -= 1; }, () => { this.pending -= 1; });
    return result;
  }

  private async append(draft: unknown): Promise<WriteResult> {
    if (this.fault) return this.fault;
    const previous = this.boundary ?? { record_seq: 0, record_hash: GENESIS_HASH };
    if (previous.record_seq === Number.MAX_SAFE_INTEGER) {
      return this.fail("sequence", "record_seq_exhausted", "not_started", null);
    }
    let encoded;
    try {
      encoded = this.options.codec.encode(draft, {
        record_seq: previous.record_seq + 1,
        prev_record_hash: previous.record_hash,
        event_id: (this.options.event_id ?? randomUUID)(),
        recorded_at: (this.options.recorded_at ?? (() => new Date().toISOString()))(),
        service_instance_id: this.options.service_instance_id,
        segment_id: this.options.segment_id,
      });
    } catch (error) {
      return this.rejected(error instanceof Error ? error.message : "Invalid journal record.");
    }
    const expectedEnd = this.offset + encoded.bytes.length;
    if (!Number.isSafeInteger(expectedEnd)) {
      return this.fail("append", "file_offset_exhausted", "not_started", encoded.record.event_id);
    }
    let phase = "append";
    try {
      const appended = await this.options.files.appendFull(this.options.handle, {
        expected_offset: this.offset, bytes: encoded.bytes,
      });
      if (appended.status === "fault") {
        return this.fail("append", appended.error.code, appended.error.write_outcome, encoded.record.event_id);
      }
      if (appended.value.start_offset !== this.offset || appended.value.end_offset !== expectedEnd) {
        return this.fail("append", "offset_mismatch", "uncertain", encoded.record.event_id);
      }
      phase = "sync";
      const synced = await this.options.files.sync(this.options.handle);
      if (synced.status === "fault") return this.fail("sync", synced.error.code, "uncertain", encoded.record.event_id);
    } catch {
      return this.fail(phase, "file_port_threw", "uncertain", encoded.record.event_id);
    }
    this.offset = expectedEnd;
    this.boundary = Object.freeze({
      event_id: encoded.record.event_id,
      record_seq: encoded.record.record_seq,
      record_hash: encoded.record.record_hash,
      segment_id: encoded.record.segment_id,
      storage_epoch: this.epoch,
    });
    return { status: "durable", receipt: this.boundary };
  }

  private rejected(message: string): WriteResult {
    return { status: "rejected", code: "validation", message };
  }

  private fail(phase: string, code: string, write_outcome: "not_started" | "uncertain", attempted_event_id: string | null): StorageFault {
    this.epoch += 1;
    this.fault = Object.freeze({
      status: "storage_fault", phase, code, write_outcome, attempted_event_id,
      last_durable_boundary: this.boundary, storage_epoch: this.epoch,
    });
    return this.fault;
  }
}
