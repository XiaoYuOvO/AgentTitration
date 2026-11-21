import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Sha256, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { createJournalRecordSchema, JournalEventType } from "./journal-schema.js";

export const TailQuarantineEvidenceSchema = Type.Object({
  evidence_id: Uuid, segment_id: Uuid,
  source_byte_length: PositiveInteger, source_sha256: Sha256,
  first_record_seq: PositiveInteger, prev_record_hash: Sha256, valid_prefix_bytes: NonNegativeInteger,
  last_record_seq: NonNegativeInteger, last_record_hash: Sha256,
  tail_byte_length: PositiveInteger, tail_sha256: Sha256,
}, { additionalProperties: false });
export const TailQuarantinePayloadSchema = Type.Object({
  evidence: TailQuarantineEvidenceSchema,
  previous_boundary: Type.Object({ record_seq: NonNegativeInteger, record_hash: Sha256 }, { additionalProperties: false }),
}, { additionalProperties: false });
const envelope = createJournalRecordSchema(JournalEventType.TailIsolated, TailQuarantinePayloadSchema);
export const TailQuarantineRecordSchema = Type.Object({ ...envelope.properties,
  correlation: Type.Object({}, { additionalProperties: false }),
}, { additionalProperties: false });
export const TailQuarantineDraftSchema = Type.Pick(TailQuarantineRecordSchema, ["event_type", "correlation", "payload"]);
export type TailQuarantineEvidence = DeepReadonly<Static<typeof TailQuarantineEvidenceSchema>>;
export type TailQuarantineDraft = DeepReadonly<Static<typeof TailQuarantineDraftSchema>>;
