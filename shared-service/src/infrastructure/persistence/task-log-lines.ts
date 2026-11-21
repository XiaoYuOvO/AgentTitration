import { FileStatus } from "../../ports/platform.js";
import type { FileHandle } from "../../ports/platform.js";
import { JournalReadCode, JournalReadFailure, JournalReadPhase, journalReadError } from "./journal-segment-types.js";
import type { JournalReadPort } from "./journal-segment-types.js";
import { requireTaskLog as check } from "./task-log-types.js";
import type { TaskLogLimits } from "./task-log-types.js";

export class TaskLogLineReader {
  private buffer: Buffer = Buffer.alloc(0);
  private readOffset: number;
  constructor(private readonly files: JournalReadPort, private readonly handle: FileHandle, offset: number,
    private readonly end: number, private readonly limits: TaskLogLimits) { this.readOffset = offset; }
  async next(): Promise<Buffer | null> {
    const parts: Buffer[] = []; let length = 0;
    for (;;) {
      const newline = this.buffer.indexOf(10), count = newline < 0 ? this.buffer.length : newline + 1;
      length += count;
      check(length <= this.limits.max_line_bytes, "Task log line exceeds its limit.", JournalReadPhase.Read, JournalReadCode.LineLimit);
      if (count > 0) parts.push(this.buffer.subarray(0, count));
      this.buffer = this.buffer.subarray(count);
      if (newline >= 0) return Buffer.concat(parts, length);
      if (this.readOffset === this.end) {
        check(length === 0, "Durable task log prefix ends inside a line.", JournalReadPhase.Verify, JournalReadCode.ClosedTail);
        return null;
      }
      await this.fill();
    }
  }
  private async fill(): Promise<void> {
    const max_bytes = Math.min(this.limits.read_chunk_bytes, this.end - this.readOffset);
    const read = await this.files.read(this.handle, { offset: this.readOffset, max_bytes });
    if (read.status === FileStatus.Fault) throw new JournalReadFailure(journalReadError(JournalReadPhase.Read, JournalReadCode.ReadFailed, "Task log read failed.", read.error));
    check(read.value.bytes.byteLength <= max_bytes, "Task log read exceeded its byte limit.", JournalReadPhase.Read, JournalReadCode.InvalidRead);
    check(read.value.bytes.byteLength > 0, "Task log read did not reach its durable boundary.", JournalReadPhase.Read, JournalReadCode.NoProgress);
    this.readOffset += read.value.bytes.byteLength; this.buffer = Buffer.from(read.value.bytes);
  }
}
