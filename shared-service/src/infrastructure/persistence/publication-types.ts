import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, SchemaVersion, Sha256, Uuid } from "../../../../contracts/src/common.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import { JournalSegmentReferenceSchema } from "./journal-segment-types.js";
import { SourceEvidenceSchema } from "./source-evidence-types.js";
import type { JournalReadError, JournalSegmentSummary } from "./journal-segment-types.js";

export enum BaselineLineKind { Header = "header", Footer = "footer" }
export enum PublicationReadPhase { Manifest = "manifest", PublicationChain = "publication_chain", Generation = "generation", Baseline = "baseline", SourceEvidence = "source_evidence", Segments = "segments" }
export enum PublicationReadStatus { VerifiedPrefix = "verified_prefix", IncompleteTail = "incomplete_tail", Rejected = "rejected" }
export enum PublicationReadCode {
  Busy = "busy", Stopped = "stopped", FileFailed = "file_failed", InvalidJson = "invalid_json", InvalidSchema = "invalid_schema",
  HashMismatch = "hash_mismatch", GenerationMismatch = "generation_mismatch", InvalidReferences = "invalid_references",
  InvalidBaseline = "invalid_baseline", UnsupportedBaseline = "unsupported_baseline", SegmentFailed = "segment_failed",
  InvalidEvidence = "invalid_evidence", InvalidPublicationChain = "invalid_publication_chain", PublicationLimit = "publication_limit",
}
export const PUBLICATION_MANIFEST_PATH = "journal/manifest.json";
export const PUBLICATION_FILE_LIMIT = 1048576;
const path = Type.String({ minLength: 1 });
export const PublicationManifestSchema = Type.Object({ schema_version: SchemaVersion, generation_id: Uuid,
  generation_path: path, generation_hash: Sha256 }, { additionalProperties: false });
export const PublicationGenerationSchema = Type.Object({ schema_version: SchemaVersion, generation_id: Uuid,
  previous_generation_id: Type.Union([Uuid, Type.Null()]),
  baseline: Type.Object({ path, sha256: Sha256, through_record_seq: NonNegativeInteger, through_record_hash: Sha256 }, { additionalProperties: false }),
  closed_segments: Type.Array(Type.Object({ ...Type.Omit(JournalSegmentReferenceSchema.anyOf[0], ["kind"]).properties,
    source_evidence_id: Type.Optional(Uuid) }, { additionalProperties: false })),
  active_segment: Type.Omit(JournalSegmentReferenceSchema.anyOf[1], ["kind"]), source_evidence: Type.Array(SourceEvidenceSchema),
}, { additionalProperties: false });
export const BaselineHeaderSchema = Type.Object({ kind: Type.Literal(BaselineLineKind.Header), schema_version: SchemaVersion,
  generation_id: Uuid, through_record_seq: NonNegativeInteger, through_record_hash: Sha256 }, { additionalProperties: false });
export const EmptyBaselineFooterSchema = Type.Object({ kind: Type.Literal(BaselineLineKind.Footer), entity_count: Type.Literal(0),
  index_count: Type.Literal(0), content_sha256: Sha256 }, { additionalProperties: false });
export type PublicationManifest = Static<typeof PublicationManifestSchema>;
export type PublicationGeneration = Static<typeof PublicationGenerationSchema>;
export type PublicationView = Readonly<{ manifest: PublicationManifest; generation: PublicationGeneration }>;
export type PublicationReadError = Readonly<{ phase: PublicationReadPhase; path: string; code: PublicationReadCode;
  message: string; detail: JournalReadError | null }>;
type ReadSummary = Readonly<{ last_verified_boundary: DurableReceipt | null; segments: readonly JournalSegmentSummary[] }>;
export type PublicationReadResult = ReadSummary & (
  | Readonly<{ status: PublicationReadStatus.VerifiedPrefix; publication: PublicationView; error: null }>
  | Readonly<{ status: PublicationReadStatus.IncompleteTail; publication: PublicationView; error: null }>
  | Readonly<{ status: PublicationReadStatus.Rejected; publication: PublicationView | null; error: PublicationReadError }>
);
export class PublicationReadFailure extends Error {
  constructor(readonly code: PublicationReadCode, message: string, readonly detail: JournalReadError | null = null) {
    super(message); this.name = "PublicationReadFailure";
  }
}
