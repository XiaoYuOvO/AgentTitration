import { PublicationReadCode, PublicationReadFailure } from "./publication-types.js";
import type { PublicationGeneration } from "./publication-types.js";
import type { SourceEvidence } from "./source-evidence-types.js";

type ClosedSegment = PublicationGeneration["closed_segments"][number];
function invalid(): never {
  throw new PublicationReadFailure(PublicationReadCode.InvalidReferences, "Source evidence does not match its replacement segment or boundary.");
}
function replacementMatches(evidence: SourceEvidence, segment: ClosedSegment): boolean {
  return evidence.segment_id === segment.segment_id && evidence.first_record_seq === segment.first_record_seq
    && evidence.prev_record_hash === segment.prev_record_hash && evidence.valid_prefix_bytes === segment.byte_length
    && evidence.last_record_seq === segment.last_record_seq && evidence.last_record_hash === segment.last_record_hash;
}
function emptyBoundaryMatches(evidence: SourceEvidence, generation: PublicationGeneration): boolean {
  const boundaries = [{ record_seq: generation.baseline.through_record_seq, record_hash: generation.baseline.through_record_hash },
    ...generation.closed_segments.map(segment => ({ record_seq: segment.last_record_seq, record_hash: segment.last_record_hash }))];
  return evidence.last_record_seq === evidence.first_record_seq - 1 && evidence.last_record_hash === evidence.prev_record_hash
    && boundaries.some(boundary => boundary.record_seq === evidence.last_record_seq && boundary.record_hash === evidence.last_record_hash);
}
function verifyEntry(evidence: SourceEvidence, replacement: ClosedSegment | undefined, generation: PublicationGeneration, segmentIds: ReadonlySet<string>): void {
  const total = evidence.valid_prefix_bytes + evidence.tail_byte_length;
  if (!Number.isSafeInteger(total) || total !== evidence.source_byte_length) invalid();
  if (evidence.valid_prefix_bytes > 0) {
    if (!replacement || !replacementMatches(evidence, replacement)) invalid();
  } else if (replacement || segmentIds.has(evidence.segment_id) || !emptyBoundaryMatches(evidence, generation)) invalid();
}
export function verifyEvidenceReferences(generation: PublicationGeneration): void {
  const sources = new Map(generation.source_evidence.map(evidence => [evidence.evidence_id, evidence]));
  const sourceSegments = new Set(generation.source_evidence.map(evidence => evidence.segment_id));
  if (sources.size !== generation.source_evidence.length || sourceSegments.size !== sources.size) invalid();
  const replacements = new Map<string, ClosedSegment>();
  for (const segment of generation.closed_segments) {
    if (segment.source_evidence_id === undefined) continue;
    if (!sources.has(segment.source_evidence_id) || replacements.has(segment.source_evidence_id)) invalid();
    replacements.set(segment.source_evidence_id, segment);
  }
  const segmentIds = new Set([...generation.closed_segments.map(segment => segment.segment_id), generation.active_segment.segment_id]);
  for (const evidence of sources.values()) {
    verifyEntry(evidence, replacements.get(evidence.evidence_id), generation, segmentIds);
  }
}
