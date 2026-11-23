import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { SchemaVersion, Sha256, Uuid } from "../../../../contracts/src/common.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { canonicalJson } from "./canonical-json.js";
import { PublicationManifestSchema, PublicationReadCode, PublicationReadFailure, PUBLICATION_MANIFEST_PATH } from "./publication-types.js";
import { checked, publicationHash, publicationPath } from "./publication-validation.js";

export const PUBLICATION_RECORD_DIRECTORY = "journal/publications";
export const PUBLICATION_RECORD_FILE_LIMIT = 65536;
export const PUBLICATION_CHAIN_LIMITS = Object.freeze({ max_records: Number.MAX_SAFE_INTEGER, max_bytes: Number.MAX_SAFE_INTEGER });
export const PublicationRecordBodySchema = Type.Object({ schema_version: SchemaVersion,
  publication_seq: Type.Integer({ minimum: 1, maximum: PUBLICATION_CHAIN_LIMITS.max_records }),
  previous_publication_hash: Sha256, previous_generation_id: Uuid, manifest: PublicationManifestSchema }, { additionalProperties: false });
export const PublicationRecordSchema = Type.Object({ ...PublicationRecordBodySchema.properties, publication_hash: Sha256 }, { additionalProperties: false });
export type PublicationRecordBody = Static<typeof PublicationRecordBodySchema>;
export type PublicationRecord = Static<typeof PublicationRecordSchema>;
const validateBody = createValidator(PublicationRecordBodySchema), validateRecord = createValidator(PublicationRecordSchema);
function jsonLine(input: unknown): Buffer {
  try { return Buffer.from(`${canonicalJson(input)}\n`); }
  catch (cause) { throw new PublicationReadFailure(PublicationReadCode.InvalidJson, cause instanceof Error ? cause.message : "Invalid publication JSON."); }
}
export function publicationRecordPath(sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new PublicationReadFailure(PublicationReadCode.PublicationLimit, "Invalid publication record sequence.");
  }
  return `${PUBLICATION_RECORD_DIRECTORY}/${String(sequence).padStart(16, "0")}.json`;
}
export function verifyPublicationDataPath(input: string): string {
  const path = publicationPath(input).toLowerCase();
  if (path === PUBLICATION_MANIFEST_PATH || path === PUBLICATION_RECORD_DIRECTORY || path.startsWith(`${PUBLICATION_RECORD_DIRECTORY}/`)
    || /^journal\/[a-z0-9-]+\.jsonl\.zstd(?:\.tmp)?$/u.test(path)) {
    throw new PublicationReadFailure(PublicationReadCode.InvalidReferences, "Data path occupies the publication namespace.");
  }
  return path;
}
function verifyBody(body: PublicationRecordBody): void {
  verifyPublicationDataPath(body.manifest.generation_path);
  if (body.previous_generation_id.toLowerCase() === body.manifest.generation_id.toLowerCase()) {
    throw new PublicationReadFailure(PublicationReadCode.GenerationMismatch, "A publication must select a new generation.");
  }
}
export function encodePublicationRecord(input: unknown): { bytes: Buffer; record: PublicationRecord } {
  const body = validateBody(input);
  if (!body.valid) throw new PublicationReadFailure(PublicationReadCode.InvalidSchema, "Invalid publication record fields.");
  verifyBody(body.value);
  const record = { ...body.value, publication_hash: publicationHash(jsonLine(body.value)) };
  const bytes = jsonLine(record);
  if (bytes.length > PUBLICATION_RECORD_FILE_LIMIT) throw new PublicationReadFailure(PublicationReadCode.PublicationLimit, "Publication record exceeds its byte limit.");
  return { bytes, record };
}
export function readPublicationRecord(bytes: Buffer): PublicationRecord {
  if (bytes.length > PUBLICATION_RECORD_FILE_LIMIT) throw new PublicationReadFailure(PublicationReadCode.PublicationLimit, "Publication record exceeds its byte limit.");
  const record = checked(bytes, validateRecord), { publication_hash, ...body } = record;
  verifyBody(body);
  if (publicationHash(jsonLine(body)) !== publication_hash) throw new PublicationReadFailure(PublicationReadCode.HashMismatch, "Publication record hash mismatch.");
  return record;
}
