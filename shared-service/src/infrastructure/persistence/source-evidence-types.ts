import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Sha256, Uuid } from "../../../../contracts/src/common.js";

export enum SourceEvidenceReason { IncompleteTail = "incomplete_tail" }
export const SourceEvidenceSchema = Type.Object({
  evidence_id: Uuid, segment_id: Uuid, source_path: Type.String({ minLength: 1 }),
  source_byte_length: PositiveInteger, source_sha256: Sha256,
  first_record_seq: PositiveInteger, prev_record_hash: Sha256, valid_prefix_bytes: NonNegativeInteger,
  last_record_seq: NonNegativeInteger, last_record_hash: Sha256,
  tail_path: Type.String({ minLength: 1 }), tail_byte_length: PositiveInteger, tail_sha256: Sha256,
  reason: Type.Literal(SourceEvidenceReason.IncompleteTail),
}, { additionalProperties: false });
export type SourceEvidence = Readonly<Static<typeof SourceEvidenceSchema>>;
