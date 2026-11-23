import { createHash } from "node:crypto";
import { constants, zstdCompressSync } from "node:zlib";
import { FileOpenMode, FileStatus } from "../../ports/platform.js";
import type { FileResult } from "../../ports/platform.js";
import type { FileReference } from "../persistence/file-verification.js";
import type { createFileSessionBackend } from "./file-session-backend.js";
import { FileSessionPath } from "./file-session-paths.js";
import { indexHeader, JOURNAL_FRAME_BYTES } from "./zstd-journal-file.js";

export enum ArchiveOperation { Compress = "compress", RemoveOriginal = "remove_original", Retire = "retire" }
export type ArchiveJob = { operation: ArchiveOperation; file: FileReference };
type Backend = ReturnType<typeof createFileSessionBackend>;

export function requireFile<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(result.error.message);
  return result.value;
}

export class JournalArchiveFiles {
  private readonly raw: FileSessionPath;
  private readonly packed: FileSessionPath;
  private readonly candidate: FileSessionPath;

  constructor(private readonly files: Backend, private readonly ref: FileReference) {
    if (!/^journal\/[a-z0-9-]+\.jsonl$/iu.test(ref.path)) throw new Error("闭段路径无效。");
    this.raw = FileSessionPath.retiredJournal(ref.path);
    this.packed = FileSessionPath.parse(ref.path + ".zstd");
    this.candidate = FileSessionPath.parse(ref.path + ".zstd.tmp");
  }

  private open(path: FileSessionPath) {
    const result = this.files.openExisting(path, FileOpenMode.Read);
    return result.status === FileStatus.Fault && result.error.platform_code === "ENOENT" ? null : requireFile(result);
  }

  private visit(id: number, accept: (bytes: Uint8Array) => void) {
    let offset = 0;
    let partial: Uint8Array[] = [];
    try {
      for (;;) {
        const remaining = JOURNAL_FRAME_BYTES - offset % JOURNAL_FRAME_BYTES;
        const { bytes, eof } = requireFile(this.files.read(id, { offset, max_bytes: remaining }));
        if (!bytes.length && !eof) throw new Error("闭段读取未取得进展。");
        if (bytes.length) partial.push(bytes);
        offset += bytes.length;
        if (eof || bytes.length === remaining) {
          if (partial.length) accept(partial.length === 1 ? partial[0]! : Buffer.concat(partial));
          partial = [];
        }
        if (eof) return offset;
      }
    } finally { requireFile(this.files.close(id)); }
  }

  private digest(id: number) {
    const hash = createHash("sha256");
    const byte_length = this.visit(id, bytes => hash.update(bytes));
    return { byte_length, sha256: hash.digest("hex") };
  }

  private verify(path: FileSessionPath) {
    const decoded = this.digest(requireFile(this.files.openCompressed(path)));
    if (decoded.byte_length !== this.ref.byte_length || decoded.sha256 !== this.ref.sha256) {
      throw new Error("解压结果与闭段目录的长度或 SHA-256 不符。");
    }
  }

  private removePhysical(path: FileSessionPath) {
    const id = this.open(path);
    if (id !== null) requireFile(this.files.removeVerified(path, this.digest(id)));
  }

  private build(source: number) {
    const target = requireFile(this.files.createExclusive(this.candidate));
    const hash = createHash("sha256"), ends: number[] = [];
    let offset = 0;
    const append = (bytes: Uint8Array) => {
      offset = requireFile(this.files.appendFull(target, { expected_offset: offset, bytes })).end_offset;
      hash.update(bytes);
    };
    try {
      const length = this.visit(source, bytes => {
        append(zstdCompressSync(bytes, { params: { [constants.ZSTD_c_checksumFlag]: 1 } }));
        ends.push(offset);
      });
      append(indexHeader(ends.length));
      ends.push(length);
      for (let start = 0; start < ends.length; start += 8192) {
        const entries = ends.slice(start, start + 8192), block = Buffer.allocUnsafe(entries.length * 8);
        entries.forEach((end, i) => block.writeBigUInt64LE(BigInt(end), i * 8));
        append(block);
      }
      requireFile(this.files.sync(target));
    } finally { requireFile(this.files.close(target)); }
    this.verify(this.candidate);
    requireFile(this.files.publishCreateOnly({ source: this.candidate, target: this.packed,
      expected: { byte_length: offset, sha256: hash.digest("hex") } }));
  }

  compress(): boolean {
    this.removePhysical(this.candidate);
    const source = this.open(this.raw);
    if (source === null) return false;
    const archive = this.open(this.packed);
    if (archive === null) {
      try { this.build(source); }
      catch (error) {
        if (!this.files.status().invalidated) this.removePhysical(this.candidate);
        throw error;
      }
    } else {
      requireFile(this.files.close(source));
      requireFile(this.files.close(archive));
      this.verify(this.packed);
    }
    return true;
  }

  removeOriginal(): boolean {
    requireFile(this.files.removeVerified(this.raw, this.ref));
    return false;
  }

  retire(): boolean {
    const archive = this.open(this.packed);
    if (archive !== null) {
      requireFile(this.files.close(archive));
      this.verify(this.packed);
      this.removePhysical(this.packed);
    }
    this.removePhysical(this.candidate);
    return this.removeOriginal();
  }
}
