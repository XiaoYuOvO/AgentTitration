import { randomBytes, randomUUID } from "node:crypto";
import { CredentialOperation, type CredentialUpdate, type CredentialReceipt } from "../../../../contracts/src/credential-update.js";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { CredentialStatus, RequestStatus, ApiErrorCode, type Credentials } from "../../../../contracts/src/runtime.js";
import { INITIAL_RUNTIME_PATHS } from "../../../../contracts/src/service-config.js";
import { FileStatus } from "../../ports/platform.js";
import type { AdmissionExecution } from "../../ports/admission.js";
import type { CredentialAuthority } from "../../service/credentials.js";
import { AtomicFilePublisher, CandidatePreparationStatus } from "../persistence/candidate-file.js";
import { canonicalJson } from "../persistence/canonical-json.js";
import { publicationHash } from "../persistence/publication-validation.js";
import { readPublicationFile } from "../persistence/read-publication-file.js";
import type { RuntimeWritableFileSession } from "../platform/runtime-file-session.js";

const entries = {
  [CredentialOperation.Rotate]: () => ({ status: CredentialStatus.Active as const, token: randomBytes(32).toString("base64url") }),
  [CredentialOperation.Revoke]: () => ({ status: CredentialStatus.Revoked as const, token: null }),
} satisfies Record<CredentialOperation, () => object>;
const failure = (status: RequestStatus.Unknown | RequestStatus.Failed) => ({ status, task_id: null, result: null,
  error: { code: ApiErrorCode.StorageUnavailable, message: "凭据文件更新未获确认。", details: null } });

export class RuntimeCredentialUpdates {
  private uncertain = false;
  constructor(private readonly files: RuntimeWritableFileSession, private readonly authority: CredentialAuthority,
    private readonly writable: () => boolean) {}

  check({ purpose, expected_credential_version }: CredentialUpdate) {
    if (!this.writable() || this.uncertain) return failure(RequestStatus.Failed).error;
    const current_version = this.authority.version(purpose);
    if (current_version !== expected_credential_version || !Number.isSafeInteger(current_version + 1)) {
      return { code: ApiErrorCode.PreconditionFailed, message: "目标凭据版本已变化或达到上限。", details: { current_version } };
    }
    return null;
  }

  async execute(input: CredentialUpdate, authorized: () => boolean): Promise<AdmissionExecution<CredentialReceipt>> {
    const { purpose, expected_credential_version, operation } = input;
    const original = await readPublicationFile(this.files, INITIAL_RUNTIME_PATHS.credentials);
    const current: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(original));
    if (!this.authority.matches(current)) return failure(RequestStatus.Failed);
    const credential_version = expected_credential_version + 1;
    const entry = { ...entries[operation](), credential_version, updated_at: new Date().toISOString() };
    const next: Credentials = { ...current, entries: { ...current.entries, [purpose]: entry } };
    const candidate_id = randomUUID(), bytes = Buffer.from(canonicalJson(next) + "\n");
    const prepared = await new AtomicFilePublisher(this.files).prepare(`credentials/.access-${candidate_id}.json`, bytes);
    if (prepared.status !== CandidatePreparationStatus.Prepared || !authorized() || this.check(input)) return failure(RequestStatus.Failed);
    try {
      const replaced = await this.files.replaceCredentials({ candidate_id,
        expected_current: { byte_length: original.byteLength, sha256: publicationHash(original) },
        expected_source: { byte_length: prepared.reference.byte_length, sha256: prepared.reference.sha256 } });
      if (replaced.status === FileStatus.Fault) {
        if (replaced.error.write_outcome === WriteOutcome.NotStarted) return failure(RequestStatus.Failed);
        return this.suspend(purpose);
      }
      this.authority.replace(next);
      return { status: RequestStatus.Succeeded, result: { purpose, credential_version, status: entry.status }, task_id: null, error: null };
    } catch { return this.suspend(purpose); }
  }

  private suspend(purpose: CredentialUpdate["purpose"]) {
    this.uncertain = true;
    this.authority.suspend(purpose);
    return failure(RequestStatus.Unknown);
  }
}
