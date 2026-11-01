import { createHash } from "node:crypto";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import { BaselineLineKind, PUBLICATION_MANIFEST_PATH } from "../../src/infrastructure/persistence/publication-types.js";
import type { PublicationGeneration, PublicationManifest } from "../../src/infrastructure/persistence/publication-types.js";
import { fixtureId } from "./action-context.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { NtRelativeFaultOperation } from "../../src/infrastructure/platform/native-file-errors.js";
import { ReadSessionErrorCode } from "../../src/infrastructure/platform/read-session-protocol.js";
import type { PlatformFault } from "../../src/ports/platform.js";

export function missingPublicationFileFault(): PlatformFault {
  return { operation: NtRelativeFaultOperation.NtCreateFile, phase: NtRelativeFaultOperation.NtCreateFile,
    code: ReadSessionErrorCode.PlatformError, platform_code: -1073741772, message: "Missing publication file.", write_outcome: WriteOutcome.NotStarted };
}

export const jsonLine = (value: unknown): Buffer => Buffer.from(`${canonicalJson(value)}\n`);
export const fileHash = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
export function createJournalPublication(segment_id: string, path: string) {
  const generation_id = fixtureId(941), baseline_path = "journal/baselines/initial.jsonl";
  const header = jsonLine({ kind: BaselineLineKind.Header, schema_version: 1, generation_id,
    through_record_seq: 0, through_record_hash: GENESIS_HASH });
  const baseline = Buffer.concat([header, jsonLine({ kind: BaselineLineKind.Footer,
    entity_count: 0, index_count: 0, content_sha256: fileHash(header) })]);
  const generation: PublicationGeneration = { schema_version: 1, generation_id, previous_generation_id: null,
    baseline: { path: baseline_path, sha256: fileHash(baseline), through_record_seq: 0, through_record_hash: GENESIS_HASH },
    closed_segments: [], active_segment: { segment_id, path, first_record_seq: 1, prev_record_hash: GENESIS_HASH }, source_evidence: [] };
  const manifest: PublicationManifest = { schema_version: 1, generation_id,
    generation_path: "journal/generations/current.json", generation_hash: GENESIS_HASH };
  const files: Record<string, Uint8Array> = { [baseline_path]: baseline };
  function refresh(): void {
    const bytes = jsonLine(generation);
    manifest.generation_hash = fileHash(bytes);
    files[manifest.generation_path] = bytes;
    files[PUBLICATION_MANIFEST_PATH] = jsonLine(manifest);
  }
  refresh();
  return { manifest, generation, files, refresh };
}
