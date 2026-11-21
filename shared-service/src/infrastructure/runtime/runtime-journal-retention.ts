import { SimulationJournalReplay } from "../persistence/simulation-journal-replay.js";
import { randomUUID } from "node:crypto";
import { FileOpenMode, FileStatus, PublicationStatus } from "../../ports/platform.js";
import type { PrunedTaskView } from "../../../../contracts/src/service-requests.js";
import type { RuntimeRecoveryFiles } from "./runtime-recovery-types.js";
import { runtimeJournalRollover } from "./runtime-journal-rollover.js";
import { CandidatePreparationStatus } from "../persistence/candidate-file.js";
import type { FileReference } from "../persistence/file-verification.js";
import { PublishedJournalReader } from "../persistence/published-journal-reader.js";
import { PublicationReadStatus } from "../persistence/publication-types.js";
import type { PublicationView } from "../persistence/publication-types.js";
import { readRetentionBaseline, saveRetentionBaseline } from "../persistence/retention-baseline.js";
import type { RetentionBaseline } from "../persistence/retention-baseline.js";
import { prepareCompletePublication, publishRecoveryPublication } from "../persistence/tail-publication.js";
import type { JournalRolloverSource } from "../persistence/journal-writer.js";
import { publicationHash } from "../persistence/publication-validation.js";
import { withPublicationFile } from "../persistence/read-publication-file.js";
import { archiveIndex } from "../persistence/retention-archive.js";

async function fileLength(files: RuntimeRecoveryFiles, path: string) {
  return withPublicationFile(files, path, async handle => {
    let offset = 0;
    for (;;) {
      const result = await files.read(handle, { offset, max_bytes: 65536 });
      if (result.status === FileStatus.Fault || (!result.value.bytes.length && !result.value.eof)) throw new Error("Cannot determine prior baseline length.");
      offset += result.value.bytes.length;
      if (result.value.eof) return offset;
    }
  });
}
export class RuntimeJournalRetention {
  publication: PublicationView | null = null;
  private cleanup: FileReference[];
  private archive;
  private readers = 0;
  constructor(private readonly files: RuntimeRecoveryFiles, private reader: PublishedJournalReader) {
    this.cleanup = [...(reader.retainedBaseline?.cleanup ?? [])];
    this.archive = archiveIndex(reader.retainedBaseline?.state.archive ?? []);
  }
  async withLogRead<T>(operation: () => Promise<T>): Promise<T> {
    this.readers++;
    try { return await operation(); } finally { this.readers--; }
  }
  archived(id: string) { return this.archive.get(id) ?? []; }
  rollover(source: JournalRolloverSource) { return runtimeJournalRollover(this.files, this.reader)(source); }

  async retryCleanup(): Promise<void> {
    if (!this.cleanup.length || this.readers > 0) return;
    if (!this.files.removeVerified) throw new Error("Verified file removal is unavailable.");
    const pending: FileReference[] = [];
    for (const file of this.cleanup) {
      const result = await this.files.removeVerified(file);
      if (result.status === FileStatus.Fault) pending.push(file);
    }
    this.cleanup = pending;
  }

  async compact(source: JournalRolloverSource, expired: readonly PrunedTaskView[]) {
    const { files } = this, epoch = source.boundary.storage_epoch;
    const reader = new PublishedJournalReader(files, epoch, new Set(expired.map(t => t.task_id))), loaded = await reader.read();
    if (loaded.status !== PublicationReadStatus.VerifiedPrefix || loaded.last_verified_boundary?.record_hash !== source.boundary.record_hash
      || loaded.publication.generation.active_segment.segment_id !== source.segment_id || loaded.segments.at(-1)?.observed_bytes !== source.offset) throw new Error("Retention source changed.");
    const generation = loaded.publication.generation, id = randomUUID(), nextId = randomUUID(), old = reader.retainedBaseline;
    const state = reader.recoverySource().retentionState(expired);
    const prior = { ...generation.baseline, byte_length: await fileLength(files, generation.baseline.path) };
    const filesToRemove = loaded.segments.map(segment => {
      if (segment.file_sha256 === null) throw new Error("Missing verified segment digest.");
      return { path: segment.path, byte_length: segment.observed_bytes, sha256: segment.file_sha256 };
    });
    const evidence = [...(old?.evidence ?? []), ...generation.source_evidence.map(entry => ({ source: entry,
      prefix_hash: generation.closed_segments.find(s => s.source_evidence_id === entry.evidence_id)?.sha256 ?? publicationHash(new Uint8Array()) }))];
    const contents: RetentionBaseline = { state, cleanup: [...this.cleanup, ...generation.source_evidence.map(e => ({ path: e.source_path, byte_length: e.source_byte_length, sha256: e.source_sha256 })), ...filesToRemove, { path: prior.path, byte_length: prior.byte_length, sha256: prior.sha256 }], evidence };
    const baseline = await saveRetentionBaseline(files, `journal/baselines/${id}.jsonl`, contents);
    const validated = await readRetentionBaseline(files, baseline, epoch);
    new SimulationJournalReplay(epoch).restoreRetention(validated.state);
    const prepared = await prepareCompletePublication(reader, files, { generation_id: id, generation_path: `journal/generations/${id}.json`,
      active_segment_id: nextId, active_segment_path: `journal/segment-${nextId}.jsonl`, publication_candidate_path: `journal/publications/.candidate-${randomUUID()}.json` }, baseline);
    if (prepared.status !== CandidatePreparationStatus.Prepared) throw new Error("Retention publication preparation failed.");
    const publication = await publishRecoveryPublication(prepared, files, epoch);
    if (publication.status !== PublicationStatus.Published) throw new Error("Retention publication could not be confirmed.");
    const next = new PublishedJournalReader(files, epoch), checked = await next.read();
    if (checked.status !== PublicationReadStatus.VerifiedPrefix || checked.publication.generation.generation_id !== id || !next.retainedBaseline) throw new Error("Retention readback failed.");
    if ((await files.close(source.handle)).status !== FileStatus.Ok) throw new Error("Cannot close retired append handle.");
    const active = checked.publication.generation.active_segment, opened = await files.openExisting(active.path, FileOpenMode.Append);
    if (opened.status !== FileStatus.Ok) throw new Error("Cannot open new active journal.");
    this.publication = checked.publication;
    this.reader = next; this.cleanup = [...next.retainedBaseline.cleanup]; this.archive = archiveIndex(next.retainedBaseline.state.archive);
    return { handle: opened.value, segment_id: active.segment_id, generation: checked.publication.generation, state: next.retainedBaseline.state.business };
  }
}
