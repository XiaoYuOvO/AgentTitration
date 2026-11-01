import type { PublicationChainProvenance } from "./publication-chain.js";
import type { PublicationView } from "./publication-types.js";
import type { JournalSegmentSummary } from "./journal-segment-types.js";

export type CompletePublicationSource = Readonly<{ publication: PublicationView; provenance: PublicationChainProvenance;
  summary: JournalSegmentSummary; storage_epoch: number }>;
export function completePublicationBoundary(source: CompletePublicationSource) {
  const active = source.publication.generation.active_segment;
  return { record_seq: source.summary.last_verified_boundary?.record_seq ?? active.first_record_seq - 1,
    record_hash: source.summary.last_verified_boundary?.record_hash ?? active.prev_record_hash };
}
