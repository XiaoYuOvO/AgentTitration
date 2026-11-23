import { readSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";

export const JOURNAL_FRAME_BYTES = 256 * 1024;
const maxCompressed = JOURNAL_FRAME_BYTES * 2;
const skippableMagic = 0x184d2a50;

export function indexHeader(frames: number): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32LE(skippableMagic);
  header.writeUInt32LE((frames + 1) * 8, 4);
  return header;
}

function integer(bytes: Buffer): number {
  const value = Number(bytes.readBigUInt64LE());
  if (!Number.isSafeInteger(value)) throw new Error("压缩段偏移超出范围。");
  return value;
}

export class ZstdJournalFile {
  readonly length: number;
  private readonly index: number;
  private cached: Buffer = Buffer.alloc(0);
  private frame = -1;

  constructor(private readonly fd: number, size: number) {
    if (!Number.isSafeInteger(size) || size < 16) throw new Error("压缩段长度无效。");
    this.length = integer(this.bytes(size - 8, 8));
    const count = Math.ceil(this.length / JOURNAL_FRAME_BYTES);
    this.index = size - 16 - count * 8;
    if (this.index < 0 || !this.bytes(this.index, 8).equals(indexHeader(count))
      || this.end(count - 1) !== this.index) throw new Error("压缩段索引无效。");
  }

  private bytes(offset: number, length: number): Buffer {
    const bytes = Buffer.allocUnsafe(length);
    let read = 0;
    while (read < length) {
      const n = readSync(this.fd, bytes, read, length - read, offset + read);
      if (!n) throw new Error("压缩段提前结束。");
      read += n;
    }
    return bytes;
  }

  private end(frame: number) {
    return frame < 0 ? 0 : integer(this.bytes(this.index + 8 + frame * 8, 8));
  }

  read(offset: number, maxBytes: number) {
    if (offset >= this.length) return { bytes: new Uint8Array(), eof: true };
    const frame = Math.floor(offset / JOURNAL_FRAME_BYTES);
    if (this.frame !== frame) {
      const start = this.end(frame - 1), end = this.end(frame);
      if (end <= start || end > this.index || end - start > maxCompressed) throw new Error("压缩帧范围无效。");
      const expected = Math.min(JOURNAL_FRAME_BYTES, this.length - frame * JOURNAL_FRAME_BYTES);
      const decoded = zstdDecompressSync(this.bytes(start, end - start), { maxOutputLength: expected });
      if (decoded.length !== expected) throw new Error("解压后的帧长度无效。");
      this.cached = decoded;
      this.frame = frame;
    }
    const within = offset % JOURNAL_FRAME_BYTES;
    const bytes = this.cached.subarray(within, within + maxBytes);
    return { bytes: new Uint8Array(bytes), eof: offset + bytes.length === this.length };
  }
}
