import { randomUUID } from "node:crypto";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { NtRelativeFaultOperation } from "../platform/native-file-errors.js";
import { ReadSessionErrorCode } from "../platform/read-session-protocol.js";
import { DiscoverySchema } from "../../../../contracts/src/runtime.js";
import type { RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { PublicationStatus } from "../../ports/platform.js";
import type { CreateOnlyPublicationPort } from "../../ports/platform.js";
import { sameDirectory } from "../client/discovery.js";
import { decodeUtf8Json } from "../client/utf8-json.js";
import { JournalReadCode, JournalReadFailure, JournalReadPhase } from "../persistence/journal-segment-types.js";
import type { JournalReadPort } from "../persistence/journal-segment-types.js";
import { publicationHash } from "../persistence/publication-validation.js";
import { readPublicationFile } from "../persistence/read-publication-file.js";
import { DiscoveryPublicationErrorCode } from "./discovery-publication.js";
import type { DiscoveryPublicationError } from "./discovery-publication.js";

export type StaleDiscoveryResult =
  | Readonly<{ status: PublicationStatus.Published; error: null; retired_path: string }>
  | Readonly<{ status: PublicationStatus.Unchanged; error: DiscoveryPublicationError | null; retired_path: null }>
  | Readonly<{ status: PublicationStatus.Uncertain; error: DiscoveryPublicationError; retired_path: string }>;
const path = "discovery/service.json", validateDiscovery = createValidator(DiscoverySchema);
const rejected = (error: DiscoveryPublicationError | null): StaleDiscoveryResult => ({ status: PublicationStatus.Unchanged, error, retired_path: null });
const uncertain = (error: DiscoveryPublicationError, retired_path: string): StaleDiscoveryResult => ({ status: PublicationStatus.Uncertain, error, retired_path });
function readError(code: DiscoveryPublicationErrorCode, cause: unknown): DiscoveryPublicationError {
  return { code, ...(cause instanceof JournalReadFailure ? { read_error: cause.detail } : {}) };
}
function absent(cause: unknown): boolean {
  return cause instanceof JournalReadFailure && cause.detail.phase === JournalReadPhase.Open && cause.detail.code === JournalReadCode.OpenFailed
    && cause.detail.close_fault === null && cause.detail.platform_fault?.platform_code === -1073741772
    && cause.detail.platform_fault.code === ReadSessionErrorCode.PlatformError
    && cause.detail.platform_fault.operation === NtRelativeFaultOperation.NtCreateFile
    && cause.detail.platform_fault.phase === NtRelativeFaultOperation.NtCreateFile
    && cause.detail.platform_fault.write_outcome === WriteOutcome.NotStarted;
}
export async function retireStaleDiscovery(files: JournalReadPort & CreateOnlyPublicationPort, identity: RuntimeDirectoryIdentity): Promise<StaleDiscoveryResult> {
  let bytes: Buffer;
  try { bytes = await readPublicationFile(files, path); }
  catch (cause) { return absent(cause) ? rejected(null) : rejected(readError(DiscoveryPublicationErrorCode.ReadFailed, cause)); }
  let input: unknown;
  try { input = decodeUtf8Json(bytes); }
  catch { return rejected({ code: DiscoveryPublicationErrorCode.InvalidDiscovery }); }
  const old = validateDiscovery(input);
  if (!old.valid) return rejected({ code: DiscoveryPublicationErrorCode.InvalidDiscovery });
  if (!sameDirectory(old.value.runtime_identity, identity)) return rejected({ code: DiscoveryPublicationErrorCode.DirectoryMismatch });
  const retired_path = `discovery/.stale-${old.value.service_instance_id}-${randomUUID()}.json`;
  try {
    const moved = await files.publishCreateOnly({ source_path: path, target_path: retired_path,
      expected_source: { byte_length: bytes.byteLength, sha256: publicationHash(bytes) } });
    if (moved.status !== PublicationStatus.Published || moved.error) {
      const error = { code: DiscoveryPublicationErrorCode.PublicationFailed, ...(moved.error ? { platform_fault: moved.error } : {}) };
      return moved.status === PublicationStatus.Unchanged ? rejected(error) : uncertain(error, retired_path);
    }
  } catch { return uncertain({ code: DiscoveryPublicationErrorCode.FilePortThrew }, retired_path); }
  try {
    const actual = await readPublicationFile(files, retired_path);
    if (!actual.equals(bytes)) return uncertain({ code: DiscoveryPublicationErrorCode.ReadbackFailed }, retired_path);
  } catch (cause) { return uncertain(readError(DiscoveryPublicationErrorCode.ReadbackFailed, cause), retired_path); }
  return { status: PublicationStatus.Published, error: null, retired_path };
}
