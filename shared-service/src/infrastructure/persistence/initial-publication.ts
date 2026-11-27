import { sameValue } from "../../domain/collections.js";
import { randomUUID } from "node:crypto";
import { Uuid } from "../../../../contracts/src/common.js";
import { WriteOutcome, WriteStatus } from "../../../../contracts/src/journal.js";
import type { CommitResult, DurableReceipt } from "../../../../contracts/src/journal.js";
import { FieldInitializationDraftSchema, SimulationInitializationDraftSchema } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationInitializationDraft } from "../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { FileStatus, PublicationStatus } from "../../ports/platform.js";
import { validateSimulationSnapshotInput } from "../simulation/snapshot-validation.js";
import type { CreateOnlyPublicationPort, FileResult, PlatformFault } from "../../ports/platform.js";
import { BusinessCommitPreparationStatus, BusinessCommitState, snapshotBusinessCommit } from "./business-commit-state.js";
import { canonicalJson } from "./canonical-json.js";
import { CandidateCreationState, AtomicFilePublisher, CandidatePreparationStatus } from "./candidate-file.js";
import type { CandidatePreparationFiles } from "./candidate-file.js";
import { closeCandidateHandle } from "./file-verification.js";
import type { CandidateError } from "./file-verification.js";
import { GENESIS_HASH } from "./journal-codec.js";
import type { JournalReadPort } from "./journal-segment-types.js";
import { AuthoritativeJournalStore } from "./journal-writer.js";
import { BaselineLineKind, PUBLICATION_FILE_LIMIT, PUBLICATION_MANIFEST_PATH, PublicationReadStatus } from "./publication-types.js";
import type { PublicationReadError, PublicationView } from "./publication-types.js";
import { publicationHash, readGeneration, readManifest, verifyEmptyBaseline } from "./publication-validation.js";
import { PublishedJournalReader } from "./published-journal-reader.js";
import { createSimulationJournalCodec } from "./simulation-journal-codec.js";

export enum InitializationStatus { Initialized = "initialized", Failed = "failed" }
export enum InitializationPhase { Validate = "validate", Commit = "commit", Prepare = "prepare", Publish = "publish", Verify = "verify" }
export enum InitializationErrorCode {
  InvalidInput = "invalid_input", FilePortThrew = "file_port_threw", FileFailed = "file_failed", CommitFailed = "commit_failed",
  CandidateFailed = "candidate_failed", PublicationFailed = "publication_failed", VerificationFailed = "verification_failed",
}
export type InitialPublicationFiles = CandidatePreparationFiles & JournalReadPort & CreateOnlyPublicationPort;
type InitializationDetails = Readonly<{ candidate_error?: CandidateError; platform_fault?: PlatformFault;
  commit_result?: CommitResult; read_error?: PublicationReadError }>;
type CreatedFile = { path: string; state: CandidateCreationState };
export type InitializationResult =
  | Readonly<{ status: InitializationStatus.Initialized; publication: PublicationView; receipt: DurableReceipt }>
  | Readonly<{ status: InitializationStatus.Failed; phase: InitializationPhase; path: string | null; code: InitializationErrorCode;
    message: string; write_outcome: WriteOutcome; detail: InitializationDetails; close_fault: PlatformFault | null; candidates: readonly CreatedFile[] }>;

const validateSimulation = createValidator(SimulationInitializationDraftSchema), validateField = createValidator(FieldInitializationDraftSchema), validateUuid = createValidator(Uuid);
const activePath = "journal/initial.jsonl", baselinePath = "journal/baselines/initial.jsonl";
const generationPath = "journal/generations/initial.json", candidatePath = "journal/.manifest-initial.json";
const jsonLine = (value: unknown): Buffer => Buffer.from(`${canonicalJson(value)}\n`);
class InitializationFailure extends Error {
  constructor(readonly code: InitializationErrorCode, readonly detail: InitializationDetails = {}) { super(code); this.name = "InitializationFailure"; }
}

function initializationDraft(input: unknown, service_instance_id: string, segment_id: string): SimulationInitializationDraft {
  const fixed = structuredClone(input);
  const simulation = validateSimulation(fixed);
  const checked = simulation.valid ? simulation : validateField(fixed);
  if (!checked.valid || !validateUuid(service_instance_id).valid) throw new InitializationFailure(InitializationErrorCode.InvalidInput);
  if (!validateSimulationSnapshotInput(checked.value.payload.snapshot).valid) throw new InitializationFailure(InitializationErrorCode.InvalidInput);
  const prepared = new BusinessCommitState().prepare(snapshotBusinessCommit(checked.value, true));
  if (prepared.status !== BusinessCommitPreparationStatus.Ready) throw new InitializationFailure(InitializationErrorCode.InvalidInput, { commit_result: prepared });
  createSimulationJournalCodec().encode(prepared.record_draft, { record_seq: 1, prev_record_hash: GENESIS_HASH,
    event_id: service_instance_id, service_instance_id, segment_id, recorded_at: "1970-01-01T00:00:00Z" });
  return checked.value;
}
function initialMetadata(generation_id: string, segment_id: string) {
  const header = jsonLine({ kind: BaselineLineKind.Header, schema_version: 1, generation_id,
    through_record_seq: 0, through_record_hash: GENESIS_HASH });
  const baseline = Buffer.concat([header, jsonLine({ kind: BaselineLineKind.Footer, entity_count: 0,
    index_count: 0, content_sha256: publicationHash(header) })]);
  const generation = { schema_version: 1 as const, generation_id, previous_generation_id: null,
    baseline: { path: baselinePath, sha256: publicationHash(baseline), through_record_seq: 0, through_record_hash: GENESIS_HASH },
    closed_segments: [], active_segment: { segment_id, path: activePath, first_record_seq: 1, prev_record_hash: GENESIS_HASH }, source_evidence: [] };
  const generationBytes = jsonLine(generation);
  const manifestBytes = jsonLine({ schema_version: 1, generation_id, generation_path: generationPath, generation_hash: publicationHash(generationBytes) });
  const manifest = readManifest(manifestBytes), publication = { manifest, generation: readGeneration(generationBytes, manifest) };
  verifyEmptyBaseline(baseline, publication.generation);
  return { publication, baseline, generationBytes, manifestBytes };
}

class InitialPublicationRunner {
  private phase = InitializationPhase.Validate;
  private path: string | null = null;
  private closeFault: PlatformFault | null = null;
  private platformFault: PlatformFault | null = null;
  private readonly candidates: CreatedFile[] = [];
  private readonly preparations: AtomicFilePublisher;
  constructor(private readonly files: InitialPublicationFiles) {
    this.preparations = new AtomicFilePublisher(files, { max_file_bytes: PUBLICATION_FILE_LIMIT, read_chunk_bytes: 65536 });
  }
  async run(service_instance_id: string, input: unknown): Promise<InitializationResult> {
    try {
      const segment_id = randomUUID(), generation_id = randomUUID();
      const draft = initializationDraft(input, service_instance_id, segment_id), plan = initialMetadata(generation_id, segment_id);
      const receipt = await this.commit(draft, service_instance_id, segment_id);
      await this.prepare(baselinePath, plan.baseline);
      await this.prepare(generationPath, plan.generationBytes);
      await this.prepare(candidatePath, plan.manifestBytes);
      this.phase = InitializationPhase.Publish; this.path = PUBLICATION_MANIFEST_PATH;
      const published = await this.files.publishCreateOnly({ source_path: candidatePath, target_path: PUBLICATION_MANIFEST_PATH });
      if (published.status !== PublicationStatus.Published || published.error) {
        throw new InitializationFailure(InitializationErrorCode.PublicationFailed, published.error ? { platform_fault: published.error } : {});
      }
      this.phase = InitializationPhase.Verify;
      const checked = await new PublishedJournalReader(this.files, 1).read();
      if (checked.status !== PublicationReadStatus.VerifiedPrefix) {
        throw new InitializationFailure(InitializationErrorCode.VerificationFailed, checked.error ? { read_error: checked.error } : {});
      }
      if (!sameValue(checked.publication, plan.publication)
        || !sameValue(checked.last_verified_boundary, receipt)) {
        throw new InitializationFailure(InitializationErrorCode.VerificationFailed);
      }
      return { status: InitializationStatus.Initialized, publication: plan.publication, receipt };
    } catch (cause) { return this.failed(cause); }
  }
  private async commit(draft: SimulationInitializationDraft, service_instance_id: string, segment_id: string): Promise<DurableReceipt> {
    this.phase = InitializationPhase.Commit; this.path = activePath;
    const candidate: CreatedFile = { path: activePath, state: CandidateCreationState.Unknown };
    this.candidates.push(candidate);
    const opened = await this.files.createExclusive(activePath);
    if (opened.status === FileStatus.Fault) {
      candidate.state = opened.error.write_outcome === WriteOutcome.NotStarted ? CandidateCreationState.NotCreated : CandidateCreationState.Unknown;
      throw new InitializationFailure(InitializationErrorCode.FileFailed, { platform_fault: opened.error });
    }
    candidate.state = CandidateCreationState.Created;
    let result: CommitResult;
    try {
      const writer = new AuthoritativeJournalStore({ files: {
        appendFull: async (handle, input) => this.capture(await this.files.appendFull(handle, input)),
        sync: async handle => this.capture(await this.files.sync(handle)),
      }, handle: opened.value, codec: createSimulationJournalCodec(),
        service_instance_id, segment_id, storage_epoch: 1, initial_offset: 0, last_durable_boundary: null, enable_simulation_commits: true });
      result = await writer.commit(draft);
    } finally { this.closeFault = await closeCandidateHandle(this.files, opened.value); }
    if (result.status !== WriteStatus.Durable) throw new InitializationFailure(InitializationErrorCode.CommitFailed, { commit_result: result });
    if (this.closeFault) throw new InitializationFailure(InitializationErrorCode.FileFailed, { platform_fault: this.closeFault });
    return result.receipt;
  }
  private async prepare(path: string, bytes: Uint8Array): Promise<void> {
    this.phase = InitializationPhase.Prepare; this.path = path;
    const candidate: CreatedFile = { path, state: CandidateCreationState.Unknown };
    this.candidates.push(candidate);
    const prepared = await this.preparations.prepare(path, bytes);
    if (prepared.status === CandidatePreparationStatus.Failed) {
      candidate.state = prepared.candidate_state;
      this.closeFault = prepared.error.close_fault;
      throw new InitializationFailure(InitializationErrorCode.CandidateFailed, { candidate_error: prepared.error });
    }
    candidate.state = CandidateCreationState.Created;
  }
  private capture<T>(result: FileResult<T>): FileResult<T> {
    if (result.status === FileStatus.Fault) this.platformFault = structuredClone(result.error);
    return result;
  }
  private failed(cause: unknown): InitializationResult {
    const failure = cause instanceof InitializationFailure ? cause : null;
    return { status: InitializationStatus.Failed, phase: this.phase, path: this.path,
      code: failure?.code ?? (this.phase === InitializationPhase.Validate ? InitializationErrorCode.InvalidInput : InitializationErrorCode.FilePortThrew),
      message: cause instanceof Error ? cause.message : "Initialization failed.",
      detail: { ...failure?.detail, ...(this.platformFault ? { platform_fault: this.platformFault } : {}) }, close_fault: this.closeFault,
      write_outcome: this.candidates.some(candidate => candidate.state !== CandidateCreationState.NotCreated) ? WriteOutcome.Uncertain : WriteOutcome.NotStarted,
      candidates: structuredClone(this.candidates) };
  }
}
export function initializeSimulationPublication(files: InitialPublicationFiles, service_instance_id: string, input: unknown): Promise<InitializationResult> {
  return new InitialPublicationRunner(files).run(service_instance_id, input);
}
