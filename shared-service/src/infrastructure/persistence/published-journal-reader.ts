import { JournalReadFailure, JournalSegmentKind, JournalSegmentStatus } from "./journal-segment-types.js";
import type { JournalReadPort, JournalSegmentSummary } from "./journal-segment-types.js";
import { PUBLICATION_MANIFEST_PATH, PublicationReadCode, PublicationReadFailure, PublicationReadPhase, PublicationReadStatus } from "./publication-types.js";
import type { PublicationGeneration, PublicationReadError, PublicationReadResult, PublicationView } from "./publication-types.js";
import { publicationHash, publicationPath, readGeneration, readManifest, verifyEmptyBaseline } from "./publication-validation.js";
import { readPublicationFile } from "./read-publication-file.js";
import { SimulationJournalReader } from "./simulation-journal-reader.js";
import { verifySourceFile, verifyTailFile } from "./source-evidence-reader.js";

function closedReference(segment: PublicationGeneration["closed_segments"][number]) {
  return { kind: JournalSegmentKind.Closed as const, path: segment.path, segment_id: segment.segment_id,
    first_record_seq: segment.first_record_seq, prev_record_hash: segment.prev_record_hash,
    byte_length: segment.byte_length, sha256: segment.sha256, last_record_seq: segment.last_record_seq, last_record_hash: segment.last_record_hash };
}

type ReadContext = { publication: PublicationView | null; segments: JournalSegmentSummary[] };
export class PublishedJournalReader {
  private readonly journal: SimulationJournalReader;
  private reading = false;
  private finished = false;
  private complete = false;
  private failure: PublicationReadError | null = null;
  private phase = PublicationReadPhase.Manifest;
  private path = PUBLICATION_MANIFEST_PATH;

  constructor(private readonly files: JournalReadPort, storage_epoch: number) {
    this.journal = new SimulationJournalReader(files, storage_epoch);
  }
  async read(): Promise<PublicationReadResult> {
    if (this.reading) return this.rejected(this.error(PublicationReadCode.Busy, "Publication read is already in progress."), null, []);
    if (this.finished) return this.rejected(this.failure ?? this.error(PublicationReadCode.Stopped, "Publication read already finished."), null, []);
    this.reading = true;
    const context: ReadContext = { publication: null, segments: [] };
    try { return await this.load(context); }
    catch (cause) {
      this.failure = cause instanceof PublicationReadFailure ? this.error(cause.code, cause.message, cause.detail)
        : this.error(PublicationReadCode.FileFailed, cause instanceof Error ? cause.message : "Publication read failed.",
          cause instanceof JournalReadFailure ? cause.detail : null);
      return this.rejected(this.failure, context.publication, context.segments);
    } finally { this.reading = false; this.finished = true; }
  }
  status() {
    return { reading: this.reading, finished: this.finished, last_verified_boundary: this.journal.status().last_verified_boundary,
      error: this.failure ? structuredClone(this.failure) : null };
  }
  recoverySource() {
    if (this.reading || !this.finished || !this.complete || this.failure) throw new Error("Publication is not complete for recovery.");
    return this.journal.recoverySource();
  }
  readTask(task_id: string) { return this.journal.readTask(task_id); }
  readDevice(device_id: string) { return this.journal.readDevice(device_id); }
  readInventory(source_id: string) { return this.journal.readInventory(source_id); }

  private async load(context: ReadContext): Promise<PublicationReadResult> {
    const segments = context.segments;
    const manifest = readManifest(await this.file(PublicationReadPhase.Manifest, PUBLICATION_MANIFEST_PATH));
    const generation = readGeneration(await this.file(PublicationReadPhase.Generation, manifest.generation_path), manifest);
    const publication = { manifest, generation };
    context.publication = publication;
    this.enter(PublicationReadPhase.Baseline, generation.baseline.path);
    if (generation.baseline.through_record_seq !== 0) throw new PublicationReadFailure(PublicationReadCode.UnsupportedBaseline,
      "A nonempty recovery baseline requires entity and index loading.");
    verifyEmptyBaseline(await readPublicationFile(this.files, this.path), generation);
    await this.verifyEvidence(generation);
    for (const reference of [...generation.closed_segments.map(closedReference),
      { ...generation.active_segment, kind: JournalSegmentKind.Active as const }]) {
      this.enter(PublicationReadPhase.Segments, reference.path);
      const result = await this.journal.readSegment(reference);
      if (result.summary) segments.push(result.summary);
      if (result.status === JournalSegmentStatus.Rejected) throw new PublicationReadFailure(PublicationReadCode.SegmentFailed, result.error.message, result.error);
      if (result.status === JournalSegmentStatus.IncompleteTail) return { status: PublicationReadStatus.IncompleteTail,
        publication, segments, last_verified_boundary: this.journal.status().last_verified_boundary, error: null };
    }
    this.complete = true;
    return { status: PublicationReadStatus.VerifiedPrefix, publication, segments,
      last_verified_boundary: this.journal.status().last_verified_boundary, error: null };
  }
  private async verifyEvidence(generation: PublicationGeneration): Promise<void> {
    const prefixes = new Map<string, string>();
    for (const segment of generation.closed_segments) {
      if (segment.source_evidence_id !== undefined) prefixes.set(segment.source_evidence_id, segment.sha256);
    }
    for (const evidence of generation.source_evidence) {
      this.enter(PublicationReadPhase.SourceEvidence, evidence.source_path);
      await verifySourceFile(this.files, evidence, prefixes.get(evidence.evidence_id) ?? publicationHash(new Uint8Array()));
      this.enter(PublicationReadPhase.SourceEvidence, evidence.tail_path);
      await verifyTailFile(this.files, evidence);
    }
  }
  private enter(phase: PublicationReadPhase, path: string): void {
    this.phase = phase; this.path = path;
    this.path = publicationPath(path);
  }
  private file(phase: PublicationReadPhase, path: string): Promise<Buffer> {
    this.enter(phase, path);
    return readPublicationFile(this.files, this.path);
  }
  private error(code: PublicationReadCode, message: string, detail: PublicationReadError["detail"] = null): PublicationReadError {
    return { phase: this.phase, path: this.path, code, message, detail };
  }
  private rejected(error: PublicationReadError, publication: PublicationView | null, segments: readonly JournalSegmentSummary[]): PublicationReadResult {
    return { status: PublicationReadStatus.Rejected, error: structuredClone(error), publication, segments,
      last_verified_boundary: this.journal.status().last_verified_boundary };
  }
}
