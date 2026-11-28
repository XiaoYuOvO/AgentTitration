import { FileStatus } from "../../ports/platform.js";
import { JournalReadCode, JournalReadFailure, JournalReadPhase, journalReadError } from "./journal-segment-types.js";
import type { JournalReadPort } from "./journal-segment-types.js";
import { PublicationReadCode, PublicationReadFailure } from "./publication-types.js";
import { withPublicationFile } from "./read-publication-file.js";
import type { SourceEvidence } from "./source-evidence-types.js";

function readFailure(code: JournalReadCode, message: string): never {
  throw new JournalReadFailure(journalReadError(JournalReadPhase.Read, code, message));
}
async function scan(files: JournalReadPort, path: string, length: number, accept: (bytes: Uint8Array, offset: number) => void): Promise<void> {
  return withPublicationFile(files, path, async handle => {
    let offset = 0;
    for (;;) {
      const max_bytes = Math.min(65536, length - offset + 1);
      const result = await files.read(handle, { offset, max_bytes });
      if (result.status === FileStatus.Fault) throw new JournalReadFailure(journalReadError(JournalReadPhase.Read, JournalReadCode.ReadFailed, "Source evidence read failed.", result.error));
      const { bytes, eof } = result.value;
      if (bytes.byteLength > max_bytes) readFailure(JournalReadCode.InvalidRead, "Evidence read exceeds the requested byte count.");
      if (bytes.byteLength === 0 && !eof) readFailure(JournalReadCode.NoProgress, "Evidence read made no progress.");
      if (bytes.byteLength > length - offset) readFailure(JournalReadCode.LengthMismatch, "Evidence file exceeds its declared length.");
      accept(bytes, offset); offset += bytes.byteLength;
      if (eof) {
        if (offset !== length) readFailure(JournalReadCode.LengthMismatch, "Evidence file is shorter than declared.");
        return;
      }
    }
  });
}
function invalid(message: string): never {
  throw new PublicationReadFailure(PublicationReadCode.InvalidEvidence, message);
}
export async function verifySourceFile(files: JournalReadPort, evidence: SourceEvidence): Promise<void> {
  let lastPrefixByte: number | undefined, tailHasLf = false;
  await scan(files, evidence.source_path, evidence.source_byte_length, (bytes, offset) => {
    const split = Math.min(bytes.byteLength, Math.max(0, evidence.valid_prefix_bytes - offset));
    const prefix = bytes.subarray(0, split), tail = bytes.subarray(split);
    if (prefix.byteLength > 0) lastPrefixByte = prefix.at(-1);
    tailHasLf ||= tail.includes(10);
  });
  if (tailHasLf || (evidence.valid_prefix_bytes > 0 && lastPrefixByte !== 10)) invalid("Evidence does not isolate exactly an unterminated tail.");
}
export async function verifyTailFile(files: JournalReadPort, evidence: SourceEvidence): Promise<void> {
  await scan(files, evidence.tail_path, evidence.tail_byte_length, bytes => {
    if (bytes.includes(10)) invalid("Saved tail evidence contains a complete line.");
  });
}
