import { artifactCleanupTask } from "../artifact-cleanup-path.js";
import { randomUUID } from "node:crypto";
import { FileOpenMode, FileStatus, PublicationStatus } from "../../ports/platform.js";
import type { PrunedTaskView } from "../../../../contracts/src/service-requests.js";
import type { RuntimeRecoveryFiles } from "./runtime-recovery-types.js";
import { runtimeJournalRollover, verifyRolloverSource } from "./runtime-journal-rollover.js";
import { CandidatePreparationStatus } from "../persistence/candidate-file.js";
import type { FileReference } from "../persistence/file-verification.js";
import type { PublishedJournalReader } from "../persistence/published-journal-reader.js";
import type { PublicationView } from "../persistence/publication-types.js";
import { readRetentionBaseline, saveRetentionBaseline } from "../persistence/retention-baseline.js";
import type { RetentionBaseline } from "../persistence/retention-baseline.js";
import { prepareCompletePublication, publishRecoveryPublication } from "../persistence/tail-publication.js";
import type { JournalRolloverSource } from "../persistence/journal-writer.js";
import { publicationHash } from "../persistence/publication-validation.js";
import { withPublicationFile } from "../persistence/read-publication-file.js";
import { archiveIndex } from "../persistence/retention-archive.js";
import type { RetainedJournalHistory } from "../persistence/retention-archive.js";
import { BusinessCommitState } from "../persistence/business-commit-state.js";

import type { RuntimeJournalArchives } from "./runtime-journal-archives.js";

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
  private evidence: RetentionBaseline["evidence"];
  constructor(private readonly files: RuntimeRecoveryFiles, private readonly reader: PublishedJournalReader, private readonly history: RetainedJournalHistory,
    private readonly archives?: RuntimeJournalArchives) {
    this.cleanup = [...(reader.retainedBaseline?.cleanup ?? [])];
    this.archive = archiveIndex(reader.retainedBaseline?.state.archive ?? []);
    this.evidence = reader.retainedBaseline?.evidence ?? [];
  }
  async withLogRead<T>(operation: () => Promise<T>): Promise<T> {
    this.readers++;
    try { return await (this.archives?.withRead(operation) ?? operation()); } finally { this.readers--; }
  }
  archived(id: string) { return this.archive.get(id) ?? []; }
  rollover(source: JournalRolloverSource) { return runtimeJournalRollover(this.files, this.reader, this.history)(source); }

  async retryCleanup(): Promise<void> {
    if (!this.cleanup.length || this.readers > 0) return;
    if (!this.files.removeVerified) throw new Error("Verified file removal is unavailable.");
    const pending: FileReference[] = [];
    for (const file of this.cleanup) {
      if (this.archives && (artifactCleanupTask(file.path) || /^journal\/[a-z0-9-]+\.jsonl$/iu.test(file.path))) {
        if (!this.archives.retire(file)) pending.push(file);
        continue;
      }
      const result = await this.files.removeVerified(file);
      if (result.status === FileStatus.Fault) pending.push(file);
    }
    this.cleanup = pending;
  }

  private async saveBaseline(source: JournalRolloverSource, expired: readonly PrunedTaskView[], business: RetentionBaseline["state"]["business"], artifacts: readonly FileReference[], id: string) {
    const { files } = this;
    const { generation, file } = await verifyRolloverSource(files, this.reader, this.history, source);
    const state = { business, boundary: source.boundary, ...this.history.retained(new Set(expired.map(task => task.task_id))) };
    const prior = { ...generation.baseline, byte_length: await fileLength(files, generation.baseline.path) };
    const filesToRemove = [...generation.closed_segments.map(({ path, byte_length, sha256 }) => ({ path, byte_length, sha256 })), file];
    const evidence = [...this.evidence, ...generation.source_evidence.map(entry => ({ source: entry,
      prefix_hash: generation.closed_segments.find(s => s.source_evidence_id === entry.evidence_id)?.sha256 ?? publicationHash(new Uint8Array()) }))];
    const contents: RetentionBaseline = { state, cleanup: [...this.cleanup, ...artifacts, ...generation.source_evidence.map(e => ({ path: e.source_path, byte_length: e.source_byte_length, sha256: e.source_sha256 })), ...filesToRemove, { path: prior.path, byte_length: prior.byte_length, sha256: prior.sha256 }], evidence };
    return saveRetentionBaseline(files, `journal/baselines/${id}.jsonl`, contents);
  }
  async compact(source: JournalRolloverSource, expired: readonly PrunedTaskView[], business: RetentionBaseline["state"]["business"], artifacts: readonly FileReference[]) {
    const { files } = this, epoch = source.boundary.storage_epoch, id = randomUUID(), nextId = randomUUID();
    const baseline = await this.saveBaseline(source, expired, business, artifacts, id);
    const candidate = await readRetentionBaseline(files, baseline, epoch);
    new BusinessCommitState().restore(candidate.state.business);
    const prepared = await prepareCompletePublication(this.reader, files, { generation_id: id, generation_path: `journal/generations/${id}.json`,
      active_segment_id: nextId, active_segment_path: `journal/segment-${nextId}.jsonl`, publication_candidate_path: `journal/publications/.candidate-${randomUUID()}.json` }, baseline);
    if (prepared.status !== CandidatePreparationStatus.Prepared) throw new Error("Retention publication preparation failed.");
    const publication = await publishRecoveryPublication(prepared, files, epoch);
    if (publication.status !== PublicationStatus.Published) throw new Error("Retention publication could not be confirmed.");
    const generation = prepared.publication.generation;
    const verified = await readRetentionBaseline(files, generation.baseline, epoch);
    if ((await files.close(source.handle)).status !== FileStatus.Ok) throw new Error("Cannot close retired append handle.");
    const active = generation.active_segment, opened = await files.openExisting(active.path, FileOpenMode.Append);
    if (opened.status !== FileStatus.Ok) throw new Error("Cannot open new active journal.");
    this.publication = prepared.publication;
    this.cleanup = verified.cleanup;
    this.evidence = verified.evidence;
    this.archive = archiveIndex(verified.state.archive);
    this.history.restore(verified.state.archive, verified.state.segments);
    return { handle: opened.value, segment_id: active.segment_id, generation, state: verified.state.business };
  }
}
