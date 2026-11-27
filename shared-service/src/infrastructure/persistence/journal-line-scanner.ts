import { createHash } from "node:crypto";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";

export type LineConsumer = { consumeLine(line: Uint8Array, segment_id: string): DurableReceipt; status(): { last_verified_boundary: DurableReceipt | null } };
import { JournalReadCode, JournalReadFailure, JournalReadPhase, journalReadError } from "./journal-segment-types.js";
import type { JournalSegmentReference, JournalSegmentSummary } from "./journal-segment-types.js";

export class JournalLineScanner {
  private readonly hash = createHash("sha256");
  private readonly line: Buffer;
  private used = 0;
  private observed = 0;
  private prefix = 0;
  private eof = false;

  constructor(private readonly replay: LineConsumer, private readonly reference: JournalSegmentReference, max_line_bytes: number) {
    this.line = Buffer.allocUnsafe(max_line_bytes);
  }
  get observedBytes(): number { return this.observed; }
  accept(bytes: Uint8Array, eof: boolean): void {
    if (!Number.isSafeInteger(this.observed + bytes.byteLength)) throw new JournalReadFailure(
      journalReadError(JournalReadPhase.Read, JournalReadCode.OffsetLimit, "Journal file offset exceeds the safe integer range."));
    this.observed += bytes.byteLength;
    this.hash.update(bytes);
    this.eof = eof;
    const chunk = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let start = 0, end = chunk.indexOf(10);
    while (end >= 0) {
      this.append(chunk.subarray(start, end + 1));
      this.replay.consumeLine(this.line.subarray(0, this.used), this.reference.segment_id);
      this.prefix += this.used;
      this.used = 0;
      start = end + 1;
      end = chunk.indexOf(10, start);
    }
    this.append(chunk.subarray(start));
  }
  summary(include_tail: boolean): JournalSegmentSummary {
    return { path: this.reference.path, segment_id: this.reference.segment_id, observed_bytes: this.observed,
      valid_prefix_bytes: this.prefix, file_sha256: this.eof ? this.hash.copy().digest("hex") : null,
      tail: include_tail && this.eof && this.used > 0 ? { offset: this.prefix, byte_length: this.used,
        sha256: createHash("sha256").update(this.line.subarray(0, this.used)).digest("hex") } : null,
      last_verified_boundary: this.replay.status().last_verified_boundary };
  }
  private append(bytes: Uint8Array): void {
    if (this.used + bytes.byteLength > this.line.byteLength) throw new JournalReadFailure(
      journalReadError(JournalReadPhase.Decode, JournalReadCode.LineLimit, "Journal line exceeds its byte limit."));
    this.line.set(bytes, this.used);
    this.used += bytes.byteLength;
  }
}
