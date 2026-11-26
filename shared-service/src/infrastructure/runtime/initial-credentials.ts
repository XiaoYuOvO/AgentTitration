import { randomBytes } from "node:crypto";
import { ClientPurpose } from "../../../../contracts/src/common.js";
import { CredentialStatus } from "../../../../contracts/src/runtime.js";
import type { Credentials } from "../../../../contracts/src/runtime.js";
import { INITIAL_RUNTIME_PATHS } from "../../../../contracts/src/service-config.js";
import { CredentialAuthority } from "../../service/credentials.js";
import { AtomicFilePublisher } from "../persistence/candidate-file.js";
import type { CandidatePreparationFiles } from "../persistence/candidate-file.js";
import { canonicalJson } from "../persistence/canonical-json.js";
import type { JournalReadPort } from "../persistence/journal-segment-types.js";
import { readPublicationFile } from "../persistence/read-publication-file.js";

export const INITIAL_CREDENTIAL_PURPOSES: readonly ClientPurpose[] = Object.freeze([ClientPurpose.Vision, ClientPurpose.Mcp, ClientPurpose.Management]);
export function createInitialCredentialPreparation() {
  const updated_at = new Date().toISOString();
  const entry = () => ({ token: randomBytes(32).toString("base64url"), credential_version: 1,
    status: CredentialStatus.Active as const, updated_at });
  const credentials: Credentials = { schema_version: 1, entries: { vision: entry(), mcp: entry(), management: entry() } };
  new CredentialAuthority(credentials);
  const bytes = Buffer.from(`${canonicalJson(credentials)}\n`);
  return (files: CandidatePreparationFiles) => new AtomicFilePublisher(files).prepare(INITIAL_RUNTIME_PATHS.credentials, bytes);
}
export async function verifyRuntimeCredentials(files: JournalReadPort): Promise<CredentialAuthority> {
  const bytes = await readPublicationFile(files, INITIAL_RUNTIME_PATHS.credentials);
  try { return new CredentialAuthority(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))); }
  catch (cause) {
    if (cause instanceof SyntaxError) cause.message = "运行凭据文件包含无效 JSON。";
    throw cause;
  }
}
