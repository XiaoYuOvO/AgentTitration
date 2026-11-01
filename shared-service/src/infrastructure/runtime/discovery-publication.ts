import { randomUUID } from "node:crypto";
import { DiscoverySchema } from "../../../../contracts/src/runtime.js";
import type { Discovery } from "../../../../contracts/src/runtime.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { PublicationStatus } from "../../ports/platform.js";
import type { CreateOnlyPublicationPort, PlatformFault } from "../../ports/platform.js";
import { CandidateCreationState, CandidatePreparationStatus, CandidatePreparations } from "../persistence/candidate-file.js";
import type { CandidatePreparationFiles } from "../persistence/candidate-file.js";
import type { CandidateError } from "../persistence/file-verification.js";
import { canonicalJson } from "../persistence/canonical-json.js";
import { JournalReadFailure } from "../persistence/journal-segment-types.js";
import type { JournalReadError, JournalReadPort } from "../persistence/journal-segment-types.js";
type DiscoveryPublicationFiles = CandidatePreparationFiles & JournalReadPort & CreateOnlyPublicationPort;
import { publicationHash } from "../persistence/publication-validation.js";
import { PUBLICATION_FILE_LIMIT } from "../persistence/publication-types.js";
import { readPublicationFile } from "../persistence/read-publication-file.js";

export enum DiscoveryPublicationState {
  Ready = "ready", Publishing = "publishing", Published = "published", Retiring = "retiring", Retired = "retired", Failed = "failed", Uncertain = "uncertain",
}
export enum DiscoveryPublicationErrorCode {
  InvalidDiscovery = "invalid_discovery", StateConflict = "state_conflict", PrepareFailed = "prepare_failed",
  PublicationFailed = "publication_failed", ReadbackFailed = "readback_failed", FilePortThrew = "file_port_threw",
  ReadFailed = "read_failed", DirectoryMismatch = "directory_mismatch",
}
export type DiscoveryPublicationError = Readonly<{ code: DiscoveryPublicationErrorCode; candidate_error?: CandidateError;
  platform_fault?: PlatformFault; read_error?: JournalReadError }>;
export type DiscoveryPublicationResult = Readonly<{ status: PublicationStatus; error: DiscoveryPublicationError | null }>;
const targetPath = "discovery/service.json", validateDiscovery = createValidator(DiscoverySchema);

export class DiscoveryPublication {
  readonly #files: DiscoveryPublicationFiles;
  readonly #discovery: Discovery;
  readonly #bytes: Buffer;
  readonly #candidate: string;
  readonly #retired: string;
  #state = DiscoveryPublicationState.Ready;
  constructor(files: DiscoveryPublicationFiles, input: unknown) {
    const checked = validateDiscovery(structuredClone(input));
    if (!checked.valid) throw new Error(DiscoveryPublicationErrorCode.InvalidDiscovery);
    this.#files = files; this.#discovery = checked.value;
    this.#bytes = Buffer.from(`${canonicalJson(checked.value)}\n`);
    this.#candidate = `discovery/.candidate-${randomUUID()}.json`;
    this.#retired = `discovery/.retired-${checked.value.service_instance_id}.json`;
  }
  get discovery(): Discovery { return structuredClone(this.#discovery); }
  get state(): DiscoveryPublicationState { return this.#state; }
  async publish(): Promise<DiscoveryPublicationResult> {
    if (this.#state !== DiscoveryPublicationState.Ready) return this.stateConflict();
    this.#state = DiscoveryPublicationState.Publishing;
    try {
      const prepared = await new CandidatePreparations(this.#files, { max_file_bytes: PUBLICATION_FILE_LIMIT, read_chunk_bytes: 65536 })
        .prepare(this.#candidate, this.#bytes);
      if (prepared.status === CandidatePreparationStatus.Failed) {
        return this.failed(prepared.candidate_state === CandidateCreationState.NotCreated ? PublicationStatus.Unchanged : PublicationStatus.Uncertain,
          { code: DiscoveryPublicationErrorCode.PrepareFailed, candidate_error: prepared.error });
      }
      return await this.move(this.#candidate, targetPath, DiscoveryPublicationState.Published);
    } catch (cause) { return this.readFailure(cause); }
  }
  async retire(): Promise<DiscoveryPublicationResult> {
    if (this.#state === DiscoveryPublicationState.Retired) return { status: PublicationStatus.Published, error: null };
    if (this.#state !== DiscoveryPublicationState.Published) return this.stateConflict();
    this.#state = DiscoveryPublicationState.Retiring;
    try { return await this.move(targetPath, this.#retired, DiscoveryPublicationState.Retired); }
    catch (cause) { return this.readFailure(cause); }
  }
  private async move(source_path: string, target_path: string,
    completed: DiscoveryPublicationState.Published | DiscoveryPublicationState.Retired): Promise<DiscoveryPublicationResult> {
    const result = await this.#files.publishCreateOnly({ source_path, target_path,
      expected_source: { byte_length: this.#bytes.byteLength, sha256: publicationHash(this.#bytes) } });
    if (result.status !== PublicationStatus.Published || result.error) {
      return this.failed(result.status === PublicationStatus.Unchanged ? PublicationStatus.Unchanged : PublicationStatus.Uncertain,
        { code: DiscoveryPublicationErrorCode.PublicationFailed, ...(result.error ? { platform_fault: result.error } : {}) });
    }
    const actual = await readPublicationFile(this.#files, target_path);
    if (!actual.equals(this.#bytes)) return this.failed(PublicationStatus.Uncertain, { code: DiscoveryPublicationErrorCode.ReadbackFailed });
    this.#state = completed;
    return { status: PublicationStatus.Published, error: null };
  }
  private readFailure(cause: unknown): DiscoveryPublicationResult {
    return this.failed(PublicationStatus.Uncertain, { code: cause instanceof JournalReadFailure
      ? DiscoveryPublicationErrorCode.ReadbackFailed : DiscoveryPublicationErrorCode.FilePortThrew,
      ...(cause instanceof JournalReadFailure ? { read_error: cause.detail } : {}) });
  }
  private failed(status: PublicationStatus.Unchanged | PublicationStatus.Uncertain, error: DiscoveryPublicationError): DiscoveryPublicationResult {
    this.#state = status === PublicationStatus.Uncertain ? DiscoveryPublicationState.Uncertain : DiscoveryPublicationState.Failed;
    return { status, error };
  }
  private stateConflict(): DiscoveryPublicationResult {
    return { status: this.#state === DiscoveryPublicationState.Uncertain ? PublicationStatus.Uncertain : PublicationStatus.Unchanged,
      error: { code: DiscoveryPublicationErrorCode.StateConflict } };
  }
}
