import type { CommitResult, DurableReceipt } from "../../../../contracts/src/journal.js";
import type { FileHandle, PlatformFault } from "../../ports/platform.js";
import type { CredentialAuthority } from "../../service/credentials.js";
import type { RuntimeWritableFileSession } from "../platform/runtime-file-session.js";
import type { JournalReadError } from "../persistence/journal-segment-types.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";
import { CandidatePreparationStatus } from "../persistence/candidate-file.js";
import type { TailQuarantinePreparation } from "../persistence/tail-isolation-types.js";
import type { TailPublicationCommitResult, TailPublicationFiles, TailPublicationPreparation } from "../persistence/tail-publication-types.js";
import { PublicationStatus } from "../../ports/platform.js";
import type { PublicationReadError, PublicationView } from "../persistence/publication-types.js";
import type { RuntimeConfiguration } from "./runtime-configuration.js";

export enum RuntimeRecoveryStatus { Ready = "ready", Failed = "failed" }
export enum RuntimeRecoveryPhase {
  Validate = "validate", Credentials = "credentials", Configuration = "configuration", Read = "read", Directories = "directories",
  Prepare = "prepare", Publish = "publish", Open = "open", Maintenance = "maintenance", Commit = "commit", Verify = "verify",
}
export enum RuntimeRecoveryCode {
  InvalidInput = "invalid_input", ValidationFailed = "validation_failed", ReadFailed = "read_failed", FileFailed = "file_failed",
  CandidateFailed = "candidate_failed", PublicationFailed = "publication_failed", WriteFailed = "write_failed",
  VerificationFailed = "verification_failed", UnexpectedFailure = "unexpected_failure",
}
export type RuntimeRecoveryInput = Readonly<{ authority?: CredentialAuthority; field?: boolean; service_instance_id: string; storage_epoch: number; recorded_at?: () => string }>;
export type RuntimeRecoveryFiles = TailPublicationFiles & Pick<RuntimeWritableFileSession, "ensureDirectory"> & Partial<Pick<RuntimeWritableFileSession, "removeVerified">>;
export type RuntimeRecoveryDetail = Readonly<{ platform_fault?: PlatformFault; read_fault?: JournalReadError; read_error?: PublicationReadError;
  isolation?: Extract<TailQuarantinePreparation, { status: CandidatePreparationStatus.Failed }>;
  preparation?: Extract<TailPublicationPreparation, { status: CandidatePreparationStatus.Failed }>;
  publication?: Exclude<TailPublicationCommitResult, { status: PublicationStatus.Published }>; write_result?: CommitResult }>;
export class RuntimeRecoveryFailure extends Error {
  constructor(readonly code: RuntimeRecoveryCode, readonly detail: RuntimeRecoveryDetail = {}, options?: ErrorOptions) {
    super(detail.platform_fault?.message ?? detail.read_fault?.message ?? code, options);
    this.name = "RuntimeRecoveryFailure";
  }
}
export type RuntimeRecoveryResult =
  | Readonly<{ status: RuntimeRecoveryStatus.Ready; configuration: RuntimeConfiguration; authority: CredentialAuthority;
    publication: PublicationView; receipt: DurableReceipt; writer: AuthoritativeJournalStore; handle: FileHandle }>
  | Readonly<{ status: RuntimeRecoveryStatus.Failed; phase: RuntimeRecoveryPhase; code: RuntimeRecoveryCode;
    detail: RuntimeRecoveryDetail; close_fault: PlatformFault | null; cause: unknown }>;
