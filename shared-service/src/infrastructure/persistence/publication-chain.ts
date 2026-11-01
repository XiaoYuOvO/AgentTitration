import { PUBLICATION_FILE_LIMIT, PublicationReadCode, PublicationReadFailure } from "./publication-types.js";
import type { PublicationManifest } from "./publication-types.js";
import { publicationHash, readManifest } from "./publication-validation.js";
import { PUBLICATION_CHAIN_LIMITS, publicationRecordPath, readPublicationRecord, verifyPublicationDataPath } from "./publication-record.js";

export type PublicationChainLimits = Readonly<{ max_records: number; max_bytes: number }>;
export type PublicationChainSnapshot = Readonly<{ publication_seq: number; publication_hash: string; manifest: PublicationManifest }>;
export type PublicationChainProvenance = Readonly<{ tip: PublicationChainSnapshot; generation_ids: readonly string[];
  generation_paths: readonly string[]; publication_bytes: number; generation_bytes: number }>;
export function checkPublicationChainLimits(limits: PublicationChainLimits): PublicationChainLimits {
  if (!Number.isSafeInteger(limits.max_records) || limits.max_records < 1 || limits.max_records > PUBLICATION_CHAIN_LIMITS.max_records
    || !Number.isSafeInteger(limits.max_bytes) || limits.max_bytes < 1 || limits.max_bytes > PUBLICATION_CHAIN_LIMITS.max_bytes) {
    throw new PublicationReadFailure(PublicationReadCode.PublicationLimit, "Invalid publication chain limits.");
  }
  return { ...limits };
}
export class PublicationChainCursor {
  readonly #limits: PublicationChainLimits;
  readonly #generationIds = new Set<string>();
  readonly #generationPaths = new Set<string>();
  #tip: PublicationChainSnapshot;
  #bytes: number;
  #failure: PublicationReadFailure | null = null;
  constructor(root: Buffer, limits: PublicationChainLimits = PUBLICATION_CHAIN_LIMITS) {
    this.#limits = checkPublicationChainLimits(limits);
    if (root.length > PUBLICATION_FILE_LIMIT || root.length > this.#limits.max_bytes) {
      throw new PublicationReadFailure(PublicationReadCode.PublicationLimit, "Initial manifest exceeds the publication byte budget.");
    }
    const manifest = readManifest(root), path = verifyPublicationDataPath(manifest.generation_path);
    this.#tip = { publication_seq: 0, publication_hash: publicationHash(root), manifest };
    this.#bytes = root.length;
    this.#generationIds.add(manifest.generation_id.toLowerCase()); this.#generationPaths.add(path);
  }
  snapshot(): PublicationChainSnapshot { return structuredClone(this.#tip); }
  nextPath(): string {
    if (this.#failure) throw this.#failure;
    return publicationRecordPath(this.#tip.publication_seq + 1);
  }
  consume(bytes: Buffer): PublicationChainSnapshot {
    if (this.#failure) throw this.#failure;
    try {
      if (this.#tip.publication_seq >= this.#limits.max_records || bytes.length > this.#limits.max_bytes - this.#bytes) {
        throw new PublicationReadFailure(PublicationReadCode.PublicationLimit, "Publication chain budget exhausted.");
      }
      const record = readPublicationRecord(bytes), path = verifyPublicationDataPath(record.manifest.generation_path);
      if (record.publication_seq !== this.#tip.publication_seq + 1 || record.previous_publication_hash !== this.#tip.publication_hash
        || record.previous_generation_id !== this.#tip.manifest.generation_id
        || this.#generationIds.has(record.manifest.generation_id.toLowerCase()) || this.#generationPaths.has(path)) {
        throw new PublicationReadFailure(PublicationReadCode.InvalidPublicationChain, "Publication predecessor, sequence or generation is invalid.");
      }
      this.#tip = { publication_seq: record.publication_seq, publication_hash: record.publication_hash, manifest: record.manifest };
      this.#bytes += bytes.length;
      this.#generationIds.add(record.manifest.generation_id.toLowerCase()); this.#generationPaths.add(path);
      return this.snapshot();
    } catch (cause) {
      this.#failure = cause instanceof PublicationReadFailure ? cause
        : new PublicationReadFailure(PublicationReadCode.InvalidPublicationChain, cause instanceof Error ? cause.message : "Publication chain failed.");
      throw this.#failure;
    }
  }
}
