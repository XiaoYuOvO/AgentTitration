import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { TailQuarantineEvidenceSchema } from "../../../../contracts/src/tail-quarantine.js";

export enum SourceEvidenceReason { IncompleteTail = "incomplete_tail" }
export const SourceEvidenceSchema = Type.Object({
  ...TailQuarantineEvidenceSchema.properties, source_path: Type.String({ minLength: 1 }),
  tail_path: Type.String({ minLength: 1 }),
  reason: Type.Literal(SourceEvidenceReason.IncompleteTail),
}, { additionalProperties: false });
export type SourceEvidence = Readonly<Static<typeof SourceEvidenceSchema>>;
