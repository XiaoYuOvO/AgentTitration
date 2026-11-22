import { randomUUID } from "node:crypto";
import { FileOpenMode, FileStatus, PublicationStatus } from "../../ports/platform.js";
import { verifyActiveJournal } from "../persistence/verify-active-journal.js";
import { CandidatePreparationStatus } from "../persistence/candidate-file.js";
import type { JournalRollover, JournalRolloverSource } from "../persistence/journal-writer.js";
import type { RetainedJournalHistory } from "../persistence/retention-archive.js";
import type { PublishedJournalReader } from "../persistence/published-journal-reader.js";
import { prepareCompletePublication, publishRecoveryPublication } from "../persistence/tail-publication.js";
import type { RuntimeRecoveryFiles } from "./runtime-recovery-types.js";

export async function verifyRolloverSource(files: RuntimeRecoveryFiles, reader: PublishedJournalReader, history: RetainedJournalHistory, source: JournalRolloverSource) {
  const { generation, boundary, offset, segment_id } = source;
  if (!generation) throw new Error("Missing active journal generation.");
  const summary = await verifyActiveJournal(files, generation.active_segment, boundary, history);
  if (summary.segment_id !== segment_id || summary.valid_prefix_bytes !== offset || summary.file_sha256 === null) throw new Error("Active journal changed before rollover.");
  reader.updateActiveSummary(generation.generation_id, summary);
  return { generation, file: { path: summary.path, byte_length: summary.observed_bytes, sha256: summary.file_sha256 } };
}
export function runtimeJournalRollover(files: RuntimeRecoveryFiles, reader: PublishedJournalReader, history: RetainedJournalHistory): JournalRollover {
  return async source => {
    const { handle, boundary } = source;
    const epoch = boundary.storage_epoch;
    await verifyRolloverSource(files, reader, history, source);
    const generation_id = randomUUID(), active_segment_id = randomUUID();
    const prepared = await prepareCompletePublication(reader, files, {
      generation_id, generation_path: `journal/generations/${generation_id}.json`, active_segment_id,
      active_segment_path: `journal/segment-${active_segment_id}.jsonl`, publication_candidate_path: `journal/publications/.candidate-${randomUUID()}.json`,
    });
    if (prepared.status !== CandidatePreparationStatus.Prepared) throw new Error("Journal rollover preparation failed.");
    const published = await publishRecoveryPublication(prepared, files, epoch);
    if (published.status !== PublicationStatus.Published) throw new Error("Journal rollover publication failed.");
    if ((await files.close(handle)).status !== FileStatus.Ok) throw new Error("Old append handle could not be closed.");
    const opened = await files.openExisting(prepared.publication.generation.active_segment.path, FileOpenMode.Append);
    if (opened.status !== FileStatus.Ok) throw new Error("New append handle could not be opened.");
    return { handle: opened.value, segment_id: active_segment_id, generation: prepared.publication.generation };
  };
}
