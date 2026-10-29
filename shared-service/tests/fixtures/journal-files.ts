import { FileStatus, PublicationStatus } from "../../src/ports/platform.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import type { AtomicFilePort, FileHandle, FileResult, PlatformFault, PublicationResult } from "../../src/ports/platform.js";

export class MemoryJournalFiles implements AtomicFilePort {
  readonly handle: FileHandle = { id: Symbol("journal") };
  bytes: Buffer = Buffer.alloc(0);
  readonly calls: string[] = [];
  appendFault: PlatformFault | null = null;
  syncFault: PlatformFault | null = null;
  throwAppend = false;
  throwSync = false;
  offsetDelta = 0;
  beforeSync: (() => Promise<void>) | null = null;

  async createExclusive(): Promise<FileResult<FileHandle>> { return { status: FileStatus.Ok, value: this.handle }; }
  async openExisting(): Promise<FileResult<FileHandle>> { return { status: FileStatus.Ok, value: this.handle }; }
  async read(_handle: FileHandle, input: { offset: number; max_bytes: number }): Promise<FileResult<{ bytes: Uint8Array; eof: boolean }>> {
    const bytes = this.bytes.subarray(input.offset, input.offset + input.max_bytes);
    return { status: FileStatus.Ok, value: { bytes, eof: input.offset + bytes.length >= this.bytes.length } };
  }
  async appendFull(_handle: FileHandle, input: { expected_offset: number; bytes: Uint8Array }): Promise<FileResult<{ start_offset: number; end_offset: number }>> {
    this.calls.push("append");
    if (this.throwAppend) throw new Error("Injected append failure.");
    if (this.appendFault) return { status: FileStatus.Fault, error: this.appendFault };
    const start_offset = this.bytes.length;
    if (input.expected_offset !== start_offset) {
      return { status: FileStatus.Fault, error: { operation: "append", phase: "offset", code: "offset_mismatch", platform_code: null,
        message: "Expected offset differs from file length.", write_outcome: WriteOutcome.NotStarted } };
    }
    this.bytes = Buffer.concat([this.bytes, input.bytes]);
    return { status: FileStatus.Ok, value: { start_offset, end_offset: this.bytes.length + this.offsetDelta } };
  }
  async sync(): Promise<FileResult<void>> {
    this.calls.push("sync");
    if (this.beforeSync) await this.beforeSync();
    if (this.throwSync) throw new Error("Injected sync failure.");
    return this.syncFault ? { status: FileStatus.Fault, error: this.syncFault } : { status: FileStatus.Ok, value: undefined };
  }
  async close(): Promise<FileResult<void>> { return { status: FileStatus.Ok, value: undefined }; }
  async publishPrepared(): Promise<PublicationResult> { return { status: PublicationStatus.Unchanged, error: null }; }
}
