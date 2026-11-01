import { createHash } from "node:crypto";
import type { PublicationSourceExpectation } from "../../ports/platform.js";
import type { FileReadWin32Api } from "./win32-file-read.js";
import type { Win32Handle } from "./win32-runtime.js";

export function verifyPublicationSource(files: Pick<FileReadWin32Api, "read">, handle: Win32Handle, expected: PublicationSourceExpectation): boolean {
  const hash = createHash("sha256");
  let offset = 0;
  for (;;) {
    const max_bytes = Math.min(65536, expected.byte_length - offset + 1);
    const { bytes, eof } = files.read(handle, { offset, max_bytes });
    if (!(bytes instanceof Uint8Array) || typeof eof !== "boolean" || bytes.byteLength > max_bytes || (bytes.byteLength === 0 && !eof)) {
      throw new Error("Invalid publication source read.");
    }
    offset += bytes.byteLength;
    if (offset > expected.byte_length) return false;
    hash.update(bytes);
    if (eof) return offset === expected.byte_length && hash.digest("hex") === expected.sha256;
  }
}
