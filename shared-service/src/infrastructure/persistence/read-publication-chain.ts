import { PublicationChainCursor, checkPublicationChainLimits } from "./publication-chain.js";
import type { PublicationChainLimits, PublicationChainProvenance, PublicationChainSnapshot } from "./publication-chain.js";
import { PUBLICATION_CHAIN_LIMITS, PUBLICATION_RECORD_FILE_LIMIT, verifyPublicationDataPath } from "./publication-record.js";
import { PUBLICATION_FILE_LIMIT, PUBLICATION_MANIFEST_PATH, PublicationReadCode, PublicationReadFailure, PublicationReadPhase } from "./publication-types.js";
import type { PublicationReadError, PublicationView } from "./publication-types.js";
import { publicationPath, readGeneration } from "./publication-validation.js";
import { JournalReadCode, JournalReadFailure } from "./journal-segment-types.js";
import type { JournalReadPort } from "./journal-segment-types.js";
import { isPublicationFileMissing, readPublicationFile, withPublicationFile } from "./read-publication-file.js";

export type PublicationChainReadLimits = PublicationChainLimits & Readonly<{ max_generation_bytes: number }>;
export const PUBLICATION_CHAIN_READ_LIMITS: PublicationChainReadLimits = Object.freeze({ ...PUBLICATION_CHAIN_LIMITS, max_generation_bytes: Number.MAX_SAFE_INTEGER });
export type PublicationChainReadResult =
  | Readonly<{ ok: true; historical_data_paths: readonly string[]; publication: PublicationView; chain: PublicationChainSnapshot; provenance: PublicationChainProvenance; error: null }>
  | Readonly<{ ok: false; publication: PublicationView | null; chain: PublicationChainSnapshot | null; error: PublicationReadError }>;
class PublicationChainReadAttempt {
  private readonly limits: PublicationChainReadLimits;
  private phase = PublicationReadPhase.Manifest;
  private path = PUBLICATION_MANIFEST_PATH;
  private publicationBytes = 0;
  private generationBytes = 0;
  private readonly dataPaths = new Set<string>();
  private readonly generationIds: string[] = [];
  private readonly generationPaths: string[] = [];
  private prefix: { publication: PublicationView; chain: PublicationChainSnapshot } | null = null;
  constructor(private readonly files: JournalReadPort, limits: PublicationChainReadLimits) { this.limits = { ...limits }; }
  async read(): Promise<PublicationChainReadResult> {
    try {
      checkPublicationChainLimits(this.limits);
      if (!Number.isSafeInteger(this.limits.max_generation_bytes) || this.limits.max_generation_bytes < 1
        || this.limits.max_generation_bytes > PUBLICATION_CHAIN_READ_LIMITS.max_generation_bytes) {
        throw new PublicationReadFailure(PublicationReadCode.PublicationLimit, "Invalid generation metadata byte budget.");
      }
      const root = await this.file(PublicationReadPhase.Manifest, PUBLICATION_MANIFEST_PATH, PUBLICATION_FILE_LIMIT, this.limits.max_bytes);
      const cursor = new PublicationChainCursor(root, this.limits);
      this.publicationBytes = root.length;
      let publication = await this.generation(cursor.snapshot(), null);
      for (;;) {
        const bytes = await this.next(cursor);
        if (bytes === null) {
          const chain = cursor.snapshot();
          return { ok: true, historical_data_paths: [...this.dataPaths], publication, chain, error: null, provenance: { tip: structuredClone(chain),
            generation_ids: [...this.generationIds], generation_paths: [...this.generationPaths],
            publication_bytes: this.publicationBytes, generation_bytes: this.generationBytes } };
        }
        const tip = cursor.consume(bytes);
        this.publicationBytes += bytes.length;
        publication = await this.generation(tip, publication.manifest.generation_id);
      }
    } catch (cause) {
      const error: PublicationReadError = { phase: this.phase, path: this.path,
        code: cause instanceof PublicationReadFailure ? cause.code : PublicationReadCode.FileFailed,
        message: cause instanceof Error ? cause.message : "Publication chain read failed.",
        detail: cause instanceof PublicationReadFailure ? cause.detail : cause instanceof JournalReadFailure ? cause.detail : null };
      return { ok: false, publication: this.prefix ? structuredClone(this.prefix.publication) : null,
        chain: this.prefix ? structuredClone(this.prefix.chain) : null, error };
    }
  }
  private async generation(tip: PublicationChainSnapshot, previous: string | null): Promise<PublicationView> {
    const manifest = tip.manifest;
    const bytes = await this.file(PublicationReadPhase.Generation, manifest.generation_path, PUBLICATION_FILE_LIMIT,
      this.limits.max_generation_bytes - this.generationBytes);
    const generation = readGeneration(bytes, manifest);
    if (previous !== null && generation.previous_generation_id !== previous) {
      throw new PublicationReadFailure(PublicationReadCode.GenerationMismatch, "Generation predecessor does not match the publication record.");
    }
    for (const path of [generation.baseline.path, generation.active_segment.path, ...generation.closed_segments.map(segment => segment.path),
      ...generation.source_evidence.flatMap(evidence => [evidence.source_path, evidence.tail_path])]) verifyPublicationDataPath(path);
    for (const path of [generation.baseline.path, generation.active_segment.path, ...generation.closed_segments.map(s => s.path)]) this.dataPaths.add(path);
    this.generationBytes += bytes.length;
    this.generationIds.push(manifest.generation_id.toLowerCase());
    this.generationPaths.push(verifyPublicationDataPath(manifest.generation_path));
    const publication = { manifest, generation };
    this.prefix = { publication, chain: tip };
    return publication;
  }
  private async next(cursor: PublicationChainCursor): Promise<Buffer | null> {
    const path = cursor.nextPath();
    this.phase = PublicationReadPhase.PublicationChain; this.path = path;
    try {
      if (cursor.snapshot().publication_seq >= this.limits.max_records || this.publicationBytes >= this.limits.max_bytes) {
        await withPublicationFile(this.files, path, async () => undefined);
        throw new PublicationReadFailure(PublicationReadCode.PublicationLimit, "Publication chain budget exhausted.");
      }
      return await this.file(PublicationReadPhase.PublicationChain, path, PUBLICATION_RECORD_FILE_LIMIT, this.limits.max_bytes - this.publicationBytes);
    } catch (cause) {
      if (isPublicationFileMissing(cause)) return null;
      throw cause;
    }
  }
  private async file(phase: PublicationReadPhase, path: string, fileLimit: number, remaining: number): Promise<Buffer> {
    this.phase = phase; this.path = publicationPath(path);
    if (remaining < 1) throw new PublicationReadFailure(PublicationReadCode.PublicationLimit, "Publication metadata byte budget exhausted.");
    const limit = Math.min(fileLimit, remaining);
    try { return await readPublicationFile(this.files, this.path, limit); }
    catch (cause) {
      if (remaining < fileLimit && cause instanceof JournalReadFailure && cause.detail.code === JournalReadCode.FileLimit) {
        throw new PublicationReadFailure(PublicationReadCode.PublicationLimit, "Publication metadata byte budget exceeded.", cause.detail);
      }
      throw cause;
    }
  }
}
export function readPublicationChain(files: JournalReadPort, limits: PublicationChainReadLimits = PUBLICATION_CHAIN_READ_LIMITS): Promise<PublicationChainReadResult> {
  return new PublicationChainReadAttempt(files, limits).read();
}
