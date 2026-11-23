import { artifactCleanupTask } from "../artifact-cleanup-path.js";
import { readRetentionBaseline } from "./retention-baseline.js";
import type { RetentionBaseline } from "./retention-baseline.js";
import type { RetainedJournalHistory } from "./retention-archive.js";
import { JournalReadFailure, JournalSegmentKind, JournalSegmentStatus } from "./journal-segment-types.js";
import type { JournalReadPort, JournalSegmentSummary } from "./journal-segment-types.js";
import { PUBLICATION_MANIFEST_PATH, PublicationReadCode, PublicationReadFailure, PublicationReadPhase, PublicationReadStatus } from "./publication-types.js";
import type { PublicationGeneration, PublicationReadError, PublicationReadResult, PublicationView } from "./publication-types.js";
import { publicationHash, publicationPath, verifyEmptyBaseline } from "./publication-validation.js";
import { readPublicationChain } from "./read-publication-chain.js";
import { readPublicationFile } from "./read-publication-file.js";
import { SimulationJournalReader } from "./simulation-journal-reader.js";
import { verifySourceFile, verifyTailFile } from "./source-evidence-reader.js";
import { SourceEvidenceReason } from "./source-evidence-types.js";
import { tailIsolationEvidence } from "./tail-isolation-journal.js";
import type { SourceEvidence } from "./source-evidence-types.js";
import { CandidateErrorCode, CandidatePhase } from "./file-verification.js";
import { checkTailQuarantineTargets } from "./tail-isolation-targets.js";
import { rejectTailQuarantine } from "./tail-isolation-types.js";
import type { TailQuarantineContext } from "./tail-isolation-types.js";
import type { PublicationChainProvenance } from "./publication-chain.js";
import type { PreparedRecoveryPublication } from "./tail-publication-types.js";
import type { CompletePublicationSource } from "./complete-publication-types.js";

function closedReference(segment: PublicationGeneration["closed_segments"][number]) {
  return { kind: JournalSegmentKind.Closed as const, path: segment.path, segment_id: segment.segment_id,
    first_record_seq: segment.first_record_seq, prev_record_hash: segment.prev_record_hash,
    byte_length: segment.byte_length, sha256: segment.sha256, last_record_seq: segment.last_record_seq, last_record_hash: segment.last_record_hash };
}

type ReadContext = { publication: PublicationView | null; segments: JournalSegmentSummary[] };
export class PublishedJournalReader {
  private readonly journal: SimulationJournalReader;
  #tailSource: { files: JournalReadPort; publication: PublicationView; provenance: PublicationChainProvenance; summary: JournalSegmentSummary } | null = null;
  #tailClaimed = false;
  #completeSource: { files: JournalReadPort; value: CompletePublicationSource } | null = null;
  #completeClaimed = false;
  private reading = false;
  private finished = false;
  private complete = false;
  private failure: PublicationReadError | null = null;
  private phase = PublicationReadPhase.Manifest;
  private path = PUBLICATION_MANIFEST_PATH;

  private retention: RetentionBaseline | null = null;
  get retainedBaseline() { return this.retention; }

  constructor(private readonly files: JournalReadPort, private readonly storage_epoch: number, history?: RetainedJournalHistory) {
    this.journal = new SimulationJournalReader(files, storage_epoch, undefined, history);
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
  static takeTailQuarantine(source: PublishedJournalReader, files: JournalReadPort, input: unknown): TailQuarantineContext {
    if (!(#tailSource in source)) rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.CandidateNotReady);
    const stored = source.#tailSource;
    if (source.reading || !source.finished || !stored || source.#tailClaimed || stored.files !== files) {
      rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.CandidateNotReady);
    }
    const { summary, publication } = stored, tail = summary.tail, hash = summary.file_sha256;
    if (!tail || !hash) rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.CandidateNotReady);
    const targets = checkTailQuarantineTargets(publication, stored.provenance, summary.valid_prefix_bytes, input);
    const active = publication.generation.active_segment;
    const boundary = summary.last_verified_boundary ?? { record_seq: active.first_record_seq - 1, record_hash: active.prev_record_hash };
    const evidence: SourceEvidence = { evidence_id: targets.evidence_id, segment_id: active.segment_id,
      source_path: active.path, source_byte_length: summary.observed_bytes, source_sha256: hash,
      first_record_seq: active.first_record_seq, prev_record_hash: active.prev_record_hash, valid_prefix_bytes: summary.valid_prefix_bytes,
      last_record_seq: boundary.record_seq, last_record_hash: boundary.record_hash, tail_path: targets.tail_path,
      tail_byte_length: tail.byte_length, tail_sha256: tail.sha256, reason: SourceEvidenceReason.IncompleteTail };
    const context = { publication: structuredClone(publication), provenance: structuredClone(stored.provenance), evidence, replacement_path: targets.replacement_path };
    source.#tailClaimed = true;
    return context;
  }
  static takeCompletePublication(source: PublishedJournalReader, files: JournalReadPort): CompletePublicationSource {
    if (!(#completeSource in source)) rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.CandidateNotReady);
    const stored = source.#completeSource;
    if (source.reading || !source.finished || !source.complete || source.failure || !stored || source.#completeClaimed || stored.files !== files) {
      rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.CandidateNotReady);
    }
    const value = structuredClone(stored.value);
    source.#completeClaimed = true;
    return value;
  }
  updateActiveSummary(generation_id: string, summary: JournalSegmentSummary): void {
    const source = this.#completeSource;
    if (!source || source.value.publication.generation.generation_id !== generation_id
      || source.value.publication.generation.active_segment.segment_id !== summary.segment_id) throw new Error("Active generation changed.");
    this.#completeSource = { files: this.files, value: { ...source.value, summary } };
    this.#completeClaimed = false;
  }
  advancePublication(prepared: PreparedRecoveryPublication): void {
    const boundary = this.#tailSource?.summary.last_verified_boundary ?? this.#completeSource?.value.summary.last_verified_boundary ?? null;
    const previous = this.#tailSource?.provenance ?? this.#completeSource?.value.provenance;
    if (!previous) throw new Error("Missing verified publication prefix.");
    const { publication, next_chain, generation_file, publication_candidate } = prepared;
    const generation = publication.generation, active = generation.active_segment;
    const evidence = this.#tailSource ? generation.source_evidence.at(-1) : undefined;
    this.journal.acceptPublishedPrefix(evidence && tailIsolationEvidence(evidence));
    this.#tailSource = null;
    this.#completeSource = { files: this.files, value: { publication, storage_epoch: this.storage_epoch,
      provenance: { tip: next_chain, generation_ids: [...previous.generation_ids, generation.generation_id.toLowerCase()],
        generation_paths: [...previous.generation_paths, generation_file.path.toLowerCase()],
        publication_bytes: previous.publication_bytes + publication_candidate.byte_length,
        generation_bytes: previous.generation_bytes + generation_file.byte_length },
      summary: { path: active.path, segment_id: active.segment_id, observed_bytes: 0, valid_prefix_bytes: 0,
        file_sha256: prepared.active_segment_file.sha256, tail: null, last_verified_boundary: boundary } } };
    this.#completeClaimed = false;
    this.complete = true;
  }
  readLabCatalog() { return this.journal.readLabCatalog(); }
  readTask(task_id: string) { return this.journal.readTask(task_id); }
  readDevice(device_id: string) { return this.journal.readDevice(device_id); }
  readInventory(source_id: string) { return this.journal.readInventory(source_id); }

  private async load(context: ReadContext): Promise<PublicationReadResult> {
    const segments = context.segments;
    const selected = await readPublicationChain(this.files);
    context.publication = selected.publication;
    if (!selected.ok) {
      this.phase = selected.error.phase; this.path = selected.error.path;
      throw new PublicationReadFailure(selected.error.code, selected.error.message, selected.error.detail);
    }
    const publication = selected.publication, generation = publication.generation;
    this.enter(PublicationReadPhase.Baseline, generation.baseline.path);
    this.journal.configureTailQuarantineEvidence(generation.source_evidence.map(tailIsolationEvidence));
    if (generation.baseline.through_record_seq === 0) verifyEmptyBaseline(await readPublicationFile(this.files, this.path), generation);
    else {
      this.retention = await readRetentionBaseline(this.files, generation.baseline, this.storage_epoch);
      const live = new Set([generation.baseline.path, generation.active_segment.path, ...generation.closed_segments.map(s => s.path),
        ...generation.source_evidence.flatMap(e => [e.source_path, e.tail_path]), ...this.retention.evidence.map(e => e.source.tail_path)].map(p => p.toLowerCase()));
      const historical = new Set(selected.historical_data_paths);
      for (const ref of this.retention.cleanup) {
        if (artifactCleanupTask(ref.path)) continue;
        if (!historical.has(ref.path) || !/^journal\/(?:baselines\/)?[a-z0-9-]+\.jsonl$/iu.test(ref.path)
          || live.has(ref.path.toLowerCase())) {
          throw new PublicationReadFailure(PublicationReadCode.InvalidBaseline, "Baseline cleanup refers to an unverified file.");
        }
      }
      for (const evidence of this.retention.evidence) {
        await verifyTailFile(this.files, evidence.source);
      }
      this.journal.restoreRetention(this.retention.state);
    }
    await this.verifyEvidence(generation);
    for (const reference of [...generation.closed_segments.map(closedReference),
      { ...generation.active_segment, kind: JournalSegmentKind.Active as const }]) {
      this.enter(PublicationReadPhase.Segments, reference.path);
      const result = await this.journal.readSegment(reference);
      if (result.summary) segments.push(result.summary);
      if (result.status === JournalSegmentStatus.Rejected) throw new PublicationReadFailure(PublicationReadCode.SegmentFailed, result.error.message, result.error);
      if (result.status === JournalSegmentStatus.IncompleteTail) {
        this.#tailSource = { files: this.files, publication: structuredClone(publication), provenance: structuredClone(selected.provenance), summary: structuredClone(result.summary) };
        return { status: PublicationReadStatus.IncompleteTail,
          publication, segments, last_verified_boundary: this.journal.status().last_verified_boundary, error: null };
      }
    }
    this.#completeSource = { files: this.files, value: { publication: structuredClone(publication), provenance: structuredClone(selected.provenance),
      summary: structuredClone(segments.at(-1)!), storage_epoch: this.storage_epoch } };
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
  private error(code: PublicationReadCode, message: string, detail: PublicationReadError["detail"] = null): PublicationReadError {
    return { phase: this.phase, path: this.path, code, message, detail };
  }
  private rejected(error: PublicationReadError, publication: PublicationView | null, segments: readonly JournalSegmentSummary[]): PublicationReadResult {
    return { status: PublicationReadStatus.Rejected, error: structuredClone(error), publication, segments,
      last_verified_boundary: this.journal.status().last_verified_boundary };
  }
}
