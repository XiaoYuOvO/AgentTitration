import { randomUUID } from "node:crypto";
import { FileOpenMode, FileStatus, PublicationStatus } from "../../ports/platform.js";
import { verifyActiveJournal } from "../persistence/verify-active-journal.js";
import { CandidatePreparationStatus } from "../persistence/candidate-file.js";
import type { JournalRollover } from "../persistence/journal-writer.js";
import type { PublishedJournalReader } from "../persistence/published-journal-reader.js";
import { prepareCompletePublication, publishRecoveryPublication } from "../persistence/tail-publication.js";
import type { RuntimeRecoveryFiles } from "./runtime-recovery-types.js";

export function runtimeJournalRollover(files: RuntimeRecoveryFiles, reader: PublishedJournalReader): JournalRollover {
  return async ({ handle, segment_id, generation, boundary, offset }) => {
    const epoch = boundary.storage_epoch;
    if (!generation) throw new Error("Missing active journal generation.");
    const summary = await verifyActiveJournal(files, generation.active_segment, boundary);
    if (summary.segment_id !== segment_id || summary.valid_prefix_bytes !== offset) throw new Error("Active journal changed before rollover.");
    reader.updateActiveSummary(generation.generation_id, summary);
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
