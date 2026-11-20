import { randomUUID } from "node:crypto";
import { FileOpenMode, FileStatus, PublicationStatus } from "../../ports/platform.js";
import { sameValue } from "../../domain/collections.js";
import { CandidatePreparationStatus } from "../persistence/candidate-file.js";
import type { JournalRollover } from "../persistence/journal-writer.js";
import { PublicationReadStatus } from "../persistence/publication-types.js";
import { PublishedJournalReader } from "../persistence/published-journal-reader.js";
import { prepareCompletePublication, publishRecoveryPublication } from "../persistence/tail-publication.js";
import type { RuntimeRecoveryFiles } from "./runtime-recovery-types.js";

export function runtimeJournalRollover(files: RuntimeRecoveryFiles): JournalRollover {
  return async ({ handle, segment_id, generation, boundary, offset }) => {
    const epoch = boundary.storage_epoch;
    const reader = new PublishedJournalReader(files, epoch);
    const loaded = await reader.read();
    if (loaded.status !== PublicationReadStatus.VerifiedPrefix || !sameValue(loaded.publication.generation, generation)
      || loaded.publication.generation.active_segment.segment_id !== segment_id
      || loaded.segments.at(-1)?.valid_prefix_bytes !== offset || !sameValue(loaded.last_verified_boundary, boundary)) {
      throw new Error("Active journal changed before rollover.");
    }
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
