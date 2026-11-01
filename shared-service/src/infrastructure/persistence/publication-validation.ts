import { createHash } from "node:crypto";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";
import { normalizeRuntimePath } from "../platform/runtime-path.js";
import { canonicalJson } from "./canonical-json.js";
import { GENESIS_HASH } from "./journal-codec.js";
import { BaselineHeaderSchema, EmptyBaselineFooterSchema, PublicationGenerationSchema, PublicationManifestSchema,
  PublicationReadCode, PublicationReadFailure, PUBLICATION_MANIFEST_PATH } from "./publication-types.js";
import type { PublicationGeneration, PublicationManifest } from "./publication-types.js";
import { verifyEvidenceReferences } from "./source-evidence-references.js";

const validateManifest = createValidator(PublicationManifestSchema), validateGeneration = createValidator(PublicationGenerationSchema);
const validateHeader = createValidator(BaselineHeaderSchema), validateFooter = createValidator(EmptyBaselineFooterSchema);
export const publicationHash = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
export function publicationPath(path: string): string {
  try { return normalizeRuntimePath(path); }
  catch { throw new PublicationReadFailure(PublicationReadCode.InvalidReferences, "Invalid runtime-relative publication path."); }
}
function parseCanonical(bytes: Buffer): unknown {
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
    if (!bytes.equals(Buffer.from(`${canonicalJson(value)}\n`))) throw new Error("Expected canonical JSON followed by one LF.");
    return value;
  } catch (cause) {
    throw new PublicationReadFailure(PublicationReadCode.InvalidJson, cause instanceof Error ? cause.message : "Invalid publication JSON.");
  }
}
export function checked<T>(bytes: Buffer, validate: (input: unknown) => ValidationResult<T>): T {
  const result = validate(parseCanonical(bytes));
  if (!result.valid) throw new PublicationReadFailure(PublicationReadCode.InvalidSchema, `Invalid publication fields: ${result.issues.map(issue => issue.path).join(", ")}`);
  return result.value;
}
export function readManifest(bytes: Buffer): PublicationManifest {
  const manifest = checked(bytes, validateManifest);
  publicationPath(manifest.generation_path);
  return manifest;
}
function verifyPaths(manifest: PublicationManifest, generation: PublicationGeneration): void {
  const paths = [PUBLICATION_MANIFEST_PATH, manifest.generation_path, generation.baseline.path,
    ...generation.closed_segments.map(segment => segment.path), generation.active_segment.path,
    ...generation.source_evidence.flatMap(evidence => [evidence.source_path, evidence.tail_path])].map(publicationPath);
  const ids = [...generation.closed_segments.map(segment => segment.segment_id), generation.active_segment.segment_id];
  if (new Set(paths).size !== paths.length || new Set(ids).size !== ids.length) {
    throw new PublicationReadFailure(PublicationReadCode.InvalidReferences, "Publication paths and segment identities must be unique.");
  }
}
function verifyChain(generation: PublicationGeneration): void {
  let sequence = generation.baseline.through_record_seq, hash = generation.baseline.through_record_hash;
  if (sequence === 0 && hash !== GENESIS_HASH) throw new PublicationReadFailure(PublicationReadCode.InvalidReferences, "Invalid genesis baseline boundary.");
  for (const segment of generation.closed_segments) {
    if (segment.first_record_seq !== sequence + 1 || segment.prev_record_hash !== hash
      || segment.last_record_seq < segment.first_record_seq || segment.byte_length === 0) {
      throw new PublicationReadFailure(PublicationReadCode.InvalidReferences, "Closed segment references do not form a continuous nonempty chain.");
    }
    sequence = segment.last_record_seq; hash = segment.last_record_hash;
  }
  if (generation.active_segment.first_record_seq !== sequence + 1 || generation.active_segment.prev_record_hash !== hash) {
    throw new PublicationReadFailure(PublicationReadCode.InvalidReferences, "Active segment does not follow the published boundary.");
  }
}
export function readGeneration(bytes: Buffer, manifest: PublicationManifest): PublicationGeneration {
  if (publicationHash(bytes) !== manifest.generation_hash) throw new PublicationReadFailure(PublicationReadCode.HashMismatch, "Generation file hash mismatch.");
  const generation = checked(bytes, validateGeneration);
  if (generation.generation_id !== manifest.generation_id || generation.previous_generation_id === generation.generation_id) {
    throw new PublicationReadFailure(PublicationReadCode.GenerationMismatch, "Generation identity does not match the publication entry.");
  }
  verifyPaths(manifest, generation); verifyChain(generation); verifyEvidenceReferences(generation);
  return generation;
}
export function verifyEmptyBaseline(bytes: Buffer, generation: PublicationGeneration): void {
  if (publicationHash(bytes) !== generation.baseline.sha256) throw new PublicationReadFailure(PublicationReadCode.HashMismatch, "Baseline file hash mismatch.");
  const separator = bytes.indexOf(10);
  if (separator < 0 || bytes.at(-1) !== 10 || bytes.indexOf(10, separator + 1) !== bytes.length - 1) {
    throw new PublicationReadFailure(PublicationReadCode.InvalidBaseline, "An initial baseline must contain exactly two LF lines.");
  }
  const headerLine = bytes.subarray(0, separator + 1), header = checked(headerLine, validateHeader);
  const footer = checked(bytes.subarray(separator + 1), validateFooter);
  if (header.through_record_seq !== 0 || header.through_record_hash !== GENESIS_HASH || footer.content_sha256 !== publicationHash(headerLine)) {
    throw new PublicationReadFailure(PublicationReadCode.InvalidBaseline, "Initial baseline boundary or content hash mismatch.");
  }
}
