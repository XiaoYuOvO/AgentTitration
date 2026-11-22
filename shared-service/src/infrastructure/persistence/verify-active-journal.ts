import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import { sameValue } from "../../domain/collections.js";
import { FileStatus } from "../../ports/platform.js";
import { JournalLineScanner } from "./journal-line-scanner.js";
import { DEFAULT_JOURNAL_READ_LIMITS, JournalReadCode, JournalReadFailure, JournalReadPhase, JournalSegmentKind, journalReadError } from "./journal-segment-types.js";
import type { JournalReadPort } from "./journal-segment-types.js";
import type { PublicationGeneration } from "./publication-types.js";
import { withPublicationFile } from "./read-publication-file.js";
import { createSimulationJournalCodec } from "./simulation-journal-codec.js";
import type { RetainedJournalHistory } from "./retention-archive.js";

export async function verifyActiveJournal(files: JournalReadPort, active: PublicationGeneration["active_segment"], expected: DurableReceipt, history?: RetainedJournalHistory) {
  const codec = createSimulationJournalCodec();
  let boundary: DurableReceipt | null = null;
  const scanner = new JournalLineScanner({
    consumeLine(line, segment_id) {
      const record = codec.verifyLine(line, boundary ?? { record_seq: active.first_record_seq - 1, record_hash: active.prev_record_hash });
      if (record.segment_id !== segment_id) throw new Error("Active record belongs to another segment.");
      history?.include(record);
      return boundary = { event_id: record.event_id, record_seq: record.record_seq, record_hash: record.record_hash, segment_id, storage_epoch: expected.storage_epoch };
    },
    status: () => ({ last_verified_boundary: boundary }),
  }, { ...active, kind: JournalSegmentKind.Active }, DEFAULT_JOURNAL_READ_LIMITS.max_line_bytes);
  return withPublicationFile(files, active.path, async handle => {
    const max_bytes = DEFAULT_JOURNAL_READ_LIMITS.read_chunk_bytes;
    for (;;) {
      const read = await files.read(handle, { offset: scanner.observedBytes, max_bytes });
      if (read.status === FileStatus.Fault) throw new JournalReadFailure(journalReadError(JournalReadPhase.Read, JournalReadCode.ReadFailed, "Active journal read failed.", read.error));
      const { bytes, eof } = read.value;
      if (bytes.byteLength > max_bytes || (!eof && !bytes.byteLength)) throw new Error("Invalid active journal read.");
      scanner.accept(bytes, eof);
      if (eof) break;
    }
    const summary = scanner.summary(true);
    if (summary.tail || !sameValue(summary.last_verified_boundary, expected)) throw new Error("Active journal receipt mismatch.");
    return summary;
  });
}
