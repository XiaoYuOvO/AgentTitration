import { canonicalJson } from "./canonical-json.js";
import { CandidateErrorCode, CandidatePhase } from "./file-verification.js";
import type { FileReference } from "./file-verification.js";
import { PUBLICATION_MANIFEST_PATH, PublicationReadStatus } from "./publication-types.js";
import type { PublicationView } from "./publication-types.js";
import type { PublicationChainProvenance } from "./publication-chain.js";
import { PublishedJournalReader } from "./published-journal-reader.js";
import { rejectTailQuarantine } from "./tail-isolation-types.js";
import type { PreparedTailQuarantine, TailQuarantineFiles } from "./tail-isolation-types.js";
import { completePublicationBoundary } from "./complete-publication-types.js";
import type { CompletePublicationSource } from "./complete-publication-types.js";

export interface PublicationCommitSource {
  readonly publication: PublicationView;
  readonly provenance: PublicationChainProvenance;
  readonly status: PublicationReadStatus.VerifiedPrefix | PublicationReadStatus.IncompleteTail;
  readonly boundary: Readonly<{ record_seq: number; record_hash: string }>;
  readonly extra_files: readonly FileReference[];
  assertCurrent(reader: PublishedJournalReader, files: TailQuarantineFiles): void;
}
function assertPublication(expected: PublicationCommitSource, current: { publication: PublicationView; provenance: PublicationChainProvenance }): void {
  if (canonicalJson(current.provenance.tip) !== canonicalJson(expected.provenance.tip)
    || canonicalJson(current.publication) !== canonicalJson(expected.publication)) {
    rejectTailQuarantine(CandidatePhase.PrePublishVerify, CandidateErrorCode.HashMismatch, PUBLICATION_MANIFEST_PATH);
  }
}
export class TailPublicationSource implements PublicationCommitSource {
  readonly status = PublicationReadStatus.IncompleteTail;
  private readonly source: PreparedTailQuarantine;
  constructor(source: PreparedTailQuarantine) { this.source = structuredClone(source); }
  get publication() { return this.source.publication; }
  get provenance() { return this.source.provenance; }
  get boundary() { return { record_seq: this.source.evidence.last_record_seq, record_hash: this.source.evidence.last_record_hash }; }
  get extra_files(): readonly FileReference[] {
    const source = this.source, evidence = source.evidence;
    return [...(source.replacement ? [source.replacement] : []),
      { path: evidence.tail_path, byte_length: evidence.tail_byte_length, sha256: evidence.tail_sha256 }];
  }
  assertCurrent(reader: PublishedJournalReader, files: TailQuarantineFiles): void {
    const source = this.source;
    const current = PublishedJournalReader.claimTailQuarantine(reader, files, { evidence_id: source.evidence.evidence_id,
      replacement_path: source.replacement?.path ?? null, tail_path: source.evidence.tail_path });
    assertPublication(this, current);
    if (canonicalJson(current.evidence) !== canonicalJson(source.evidence)) {
      rejectTailQuarantine(CandidatePhase.PrePublishVerify, CandidateErrorCode.HashMismatch, PUBLICATION_MANIFEST_PATH);
    }
  }
}
function completeFingerprint(source: CompletePublicationSource): string {
  const summary = source.summary;
  return canonicalJson({ path: summary.path, segment_id: summary.segment_id, observed_bytes: summary.observed_bytes,
    valid_prefix_bytes: summary.valid_prefix_bytes, file_sha256: summary.file_sha256, boundary: completePublicationBoundary(source) });
}
export class CompletePublicationCommitSource implements PublicationCommitSource {
  readonly status = PublicationReadStatus.VerifiedPrefix;
  readonly extra_files: readonly FileReference[] = [];
  private readonly source: CompletePublicationSource;
  constructor(source: CompletePublicationSource) { this.source = structuredClone(source); }
  get publication() { return this.source.publication; }
  get provenance() { return this.source.provenance; }
  get boundary() { return completePublicationBoundary(this.source); }
  assertCurrent(reader: PublishedJournalReader, files: TailQuarantineFiles): void {
    const current = PublishedJournalReader.claimCompletePublication(reader, files);
    assertPublication(this, current);
    if (completeFingerprint(current) !== completeFingerprint(this.source)) {
      rejectTailQuarantine(CandidatePhase.PrePublishVerify, CandidateErrorCode.HashMismatch, PUBLICATION_MANIFEST_PATH);
    }
  }
}
