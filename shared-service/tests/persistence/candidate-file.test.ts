import { PublicationMode } from "../../src/ports/platform.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { PublicationStatus, FileStatus } from "../../src/ports/platform.js";
import { CandidatePreparationStatus } from "../../src/infrastructure/persistence/candidate-file.js";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { AtomicFilePort, FileHandle, FileResult, PlatformFault, PublicationResult } from "../../src/ports/platform.js";
import { StagedFileWriter } from "../../src/infrastructure/persistence/candidate-file.js";
import type { CandidatePreparation } from "../../src/infrastructure/persistence/candidate-file.js";
import { CandidateErrorCode, CandidatePhase } from "../../src/infrastructure/persistence/file-verification.js";
import type { FileReference } from "../../src/infrastructure/persistence/file-verification.js";

const source = "journal/.candidate-1";
const target = "journal/entry.json";
const data = Buffer.from("candidate bytes");
function error(code: string, write_outcome: WriteOutcome = WriteOutcome.NotStarted): PlatformFault {
  return { operation: "file", phase: code, code, message: code, platform_code: 5, write_outcome };
}
class TestFiles implements AtomicFilePort {
  readonly files = new Map<string, Buffer>();
  readonly handles = new Map<FileHandle, string>();
  readonly calls: string[] = [];
  readonly faults = new Map<string, PlatformFault>();
  readonly throws = new Set<string>();
  readonly readSizes: number[] = [];
  readonly readOffsets: number[] = [];
  chunkSize = Infinity;
  offsetDelta = 0;
  closeCount = 0;
  closeFailureAt = 0;
  readMode: "normal" | "stalled" | "oversized" = "normal";
  publicationStatus: PublicationResult["status"] = PublicationStatus.Published;
  copyOnUncertain = false;
  deferEof = false;
  onCreate: (() => void) | null = null;
  onSync: (() => void) | null = null;
  onPublish: (() => void) | null = null;

  private start(operation: string): PlatformFault | null {
    this.calls.push(operation);
    if (this.throws.has(operation)) throw new Error(operation);
    return this.faults.get(operation) ?? null;
  }
  private opened(path: string): FileHandle {
    const handle = { id: Symbol(path) };
    this.handles.set(handle, path);
    return handle;
  }
  private path(handle: FileHandle): string {
    const path = this.handles.get(handle);
    if (!path) throw new Error("Closed or unknown handle.");
    return path;
  }
  async createExclusive(path: string): Promise<FileResult<FileHandle>> {
    const fault = this.start("create");
    this.onCreate?.();
    if (fault) return { status: FileStatus.Fault, error: fault };
    if (this.files.has(path)) return { status: FileStatus.Fault, error: error("exists") };
    this.files.set(path, Buffer.alloc(0));
    return { status: FileStatus.Ok, value: this.opened(path) };
  }
  async openExisting(path: string): Promise<FileResult<FileHandle>> {
    const fault = this.start(`open:${path}`) ?? this.faults.get("open");
    if (fault) return { status: FileStatus.Fault, error: fault };
    if (!this.files.has(path)) return { status: FileStatus.Fault, error: error("missing") };
    return { status: FileStatus.Ok, value: this.opened(path) };
  }
  async appendFull(handle: FileHandle, input: { expected_offset: number; bytes: Uint8Array }): Promise<FileResult<{ start_offset: number; end_offset: number }>> {
    const fault = this.start("append");
    if (fault) return { status: FileStatus.Fault, error: fault };
    const path = this.path(handle);
    const current = this.files.get(path) ?? Buffer.alloc(0);
    if (input.expected_offset !== current.length) throw new Error("Unexpected append offset.");
    this.files.set(path, Buffer.concat([current, input.bytes]));
    return { status: FileStatus.Ok, value: { start_offset: current.length, end_offset: current.length + input.bytes.length + this.offsetDelta } };
  }
  async sync(): Promise<FileResult<void>> {
    const fault = this.start("sync");
    this.onSync?.();
    return fault ? { status: FileStatus.Fault, error: fault } : { status: FileStatus.Ok, value: undefined };
  }
  async read(handle: FileHandle, input: { offset: number; max_bytes: number }): Promise<FileResult<{ bytes: Uint8Array; eof: boolean }>> {
    const fault = this.start("read");
    this.readSizes.push(input.max_bytes);
    this.readOffsets.push(input.offset);
    if (fault) return { status: FileStatus.Fault, error: fault };
    if (this.readMode === "stalled") return { status: FileStatus.Ok, value: { bytes: new Uint8Array(), eof: false } };
    if (this.readMode === "oversized") return { status: FileStatus.Ok, value: { bytes: new Uint8Array(input.max_bytes + 1), eof: true } };
    const file = this.files.get(this.path(handle));
    if (!file) throw new Error("Missing opened file.");
    const bytes = file.subarray(input.offset, input.offset + Math.min(input.max_bytes, this.chunkSize));
    const eof = this.deferEof ? bytes.length === 0 : input.offset + bytes.length >= file.length;
    return { status: FileStatus.Ok, value: { bytes, eof } };
  }
  async close(handle: FileHandle): Promise<FileResult<void>> {
    const fault = this.start("close");
    this.closeCount += 1;
    if (fault) return { status: FileStatus.Fault, error: fault };
    if (this.closeCount === this.closeFailureAt) return { status: FileStatus.Fault, error: error("close_failed") };
    this.handles.delete(handle);
    return { status: FileStatus.Ok, value: undefined };
  }
  async publishPrepared(input: { source_path: string; target_path: string; mode: "create_only" | "replace_existing" }): Promise<PublicationResult> {
    const fault = this.start(`publish:${input.mode}`);
    if (fault) return { status: PublicationStatus.Unchanged, error: fault };
    if (input.mode === "create_only" && this.files.has(input.target_path)) return { status: PublicationStatus.Unchanged, error: error("target_exists") };
    const bytes = this.files.get(input.source_path);
    if (!bytes) throw new Error("Missing candidate.");
    if (this.publicationStatus === PublicationStatus.Published || this.copyOnUncertain) this.files.set(input.target_path, Buffer.from(bytes));
    if (this.publicationStatus === PublicationStatus.Published) this.files.delete(input.source_path);
    this.onPublish?.();
    return { status: this.publicationStatus, error: null };
  }
}
function reference(result: CandidatePreparation): FileReference {
  if (result.status !== CandidatePreparationStatus.Prepared) throw new Error(`Preparation failed: ${result.error.code}`);
  return result.reference;
}
async function prepared() {
  const files = new TestFiles();
  const candidates = new StagedFileWriter(files, { max_file_bytes: 1024, read_chunk_bytes: 4 });
  const candidate = reference(await candidates.prepare(source, data));
  return { files, candidates, candidate };
}

describe("candidate preparation", () => {
  it("snapshots bytes before I/O and reopens after sync and close for bounded verification", async () => {
    const files = new TestFiles();
    files.chunkSize = 2;
    files.deferEof = true;
    const input = Buffer.from(data);
    files.onCreate = () => input.fill(0);
    const candidates = new StagedFileWriter(files, { max_file_bytes: 1024, read_chunk_bytes: 4 });
    const result = await candidates.prepare(source, input);
    expect(reference(result)).toEqual({ path: source, byte_length: data.length, sha256: createHash("sha256").update(data).digest("hex") });
    expect(files.files.get(source)).toEqual(data);
    expect(files.calls.slice(0, 5)).toEqual(["create", "append", "sync", "close", `open:${source}`]);
    expect(files.calls.at(-1)).toBe("close");
    expect(files.handles.size).toBe(0);
    expect(files.readSizes.every((size) => size > 0 && size <= 4)).toBe(true);
    expect(files.readOffsets).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 15]);
  });

  it("syncs and verifies an empty candidate", async () => {
    const files = new TestFiles();
    const result = await new StagedFileWriter(files).prepare(source, new Uint8Array());
    expect(reference(result)).toMatchObject({ byte_length: 0, sha256: createHash("sha256").digest("hex") });
    expect(files.calls).toEqual(["create", "append", "sync", "close", `open:${source}`, "read", "close"]);
  });

  it("rejects oversized input and invalid limits before any file operation", async () => {
    const files = new TestFiles();
    const candidates = new StagedFileWriter(files, { max_file_bytes: 2, read_chunk_bytes: 1 });
    expect(await candidates.prepare(source, data)).toMatchObject({ status: "failed", candidate_state: "not_created", error: { code: "invalid_candidate_input" } });
    expect(await candidates.prepare("bad\0path", new Uint8Array())).toMatchObject({ status: "failed" });
    expect(() => new StagedFileWriter(files, { max_file_bytes: Number.MAX_SAFE_INTEGER, read_chunk_bytes: 1 })).toThrow("limits");
    expect(() => new StagedFileWriter(files, { max_file_bytes: 10, read_chunk_bytes: 1_048_577 })).toThrow("limits");
    expect(files.calls).toEqual([]);
  });

  it("retains uncertain creation as unknown without retrying", async () => {
    const files = new TestFiles();
    files.faults.set("create", error("create_unknown", WriteOutcome.Uncertain));
    expect(await new StagedFileWriter(files).prepare(source, data)).toMatchObject({ status: "failed", candidate_state: "unknown", error: { phase: "create", write_outcome: "uncertain" } });
    expect(files.calls).toEqual(["create"]);
  });

  it("never overwrites an existing candidate on exclusive-create failure", async () => {
    const files = new TestFiles();
    const existing = Buffer.from("original evidence");
    files.files.set(source, existing);
    expect(await new StagedFileWriter(files).prepare(source, data)).toMatchObject({ status: "failed", candidate_state: "not_created", error: { phase: "create", code: "exists" } });
    expect(files.files.get(source)).toEqual(existing);
    expect(files.calls).toEqual(["create"]);
  });

  it.each([WriteOutcome.NotStarted, WriteOutcome.Uncertain] as const)("retains the created candidate after append %s", async (write_outcome) => {
    const files = new TestFiles();
    files.faults.set("append", error("disk_full", write_outcome));
    expect(await new StagedFileWriter(files).prepare(source, data)).toMatchObject({ status: "failed", candidate_state: "created", error: { phase: "append", write_outcome } });
    expect(files.files.has(source)).toBe(true);
    expect(files.calls).toEqual(["create", "append", "close"]);
  });

  it("rejects inconsistent append offsets and closes the candidate", async () => {
    const files = new TestFiles();
    files.offsetDelta = -1;
    expect(await new StagedFileWriter(files).prepare(source, data)).toMatchObject({ status: "failed", error: { code: "offset_mismatch", write_outcome: "uncertain" } });
    expect(files.calls).toEqual(["create", "append", "close"]);
  });

  it("keeps sync uncertainty and its primary error if close also fails", async () => {
    const files = new TestFiles();
    files.faults.set("sync", error("sync_failed"));
    files.faults.set("close", error("close_failed"));
    expect(await new StagedFileWriter(files).prepare(source, data)).toMatchObject({ status: "failed", error: { phase: "sync", code: "sync_failed", write_outcome: "uncertain", close_fault: { code: "close_failed" } } });
    expect(files.calls).toEqual(["create", "append", "sync", "close"]);
    expect(files.files.get(source)).toEqual(data);
  });

  it.each([1, 2])("does not issue a prepared reference if close %i fails", async (closeFailureAt) => {
    const files = new TestFiles();
    files.closeFailureAt = closeFailureAt;
    expect(await new StagedFileWriter(files).prepare(source, data)).toMatchObject({ status: "failed", error: { phase: "close", code: "close_failed", close_fault: { code: "close_failed" } } });
    expect(files.files.get(source)).toEqual(data);
  });

  it.each(["short", "long", "changed"])("rejects %s contents during the preparation reread", async (change) => {
    const files = new TestFiles();
    files.onSync = () => files.files.set(source, change === "short" ? data.subarray(1) : change === "long" ? Buffer.concat([data, Buffer.from("x")]) : Buffer.alloc(data.length));
    expect(await new StagedFileWriter(files).prepare(source, data)).toMatchObject({ status: "failed", error: { code: change === "changed" ? "hash_mismatch" : "length_mismatch" } });
    expect(files.files.has(source)).toBe(true);
    expect(files.handles.size).toBe(0);
  });

  it.each(["stalled", "oversized"] as const)("stops on %s read results", async (readMode) => {
    const files = new TestFiles();
    files.readMode = readMode;
    expect(await new StagedFileWriter(files).prepare(source, data)).toMatchObject({ status: "failed", error: { code: readMode === "stalled" ? "no_read_progress" : "invalid_read_result" } });
    expect(files.calls.filter((call) => call === "read")).toHaveLength(1);
    expect(files.handles.size).toBe(0);
  });

  it("closes a read handle after verification I/O failure", async () => {
    const files = new TestFiles();
    files.faults.set("read", error("read_failed"));
    expect(await new StagedFileWriter(files).prepare(source, data)).toMatchObject({ status: "failed", error: { phase: "read", code: "read_failed" } });
    expect(files.handles.size).toBe(0);
    expect(files.calls.at(-1)).toBe("close");
  });

  it.each(["create", "append", "sync", `open:${source}`, "read", "close"])("captures thrown %s failures without deleting evidence", async (operation) => {
    const files = new TestFiles();
    files.throws.add(operation);
    const result = await new StagedFileWriter(files).prepare(source, data);
    expect(result).toMatchObject({ status: "failed", error: { code: "file_port_threw", write_outcome: "uncertain" } });
    if (operation !== "create") expect(files.files.has(source)).toBe(true);
  });
});

describe("candidate publication", () => {
  it.each([PublicationMode.CreateOnly, PublicationMode.ReplaceExisting] as const)("publishes using %s and reopens the target for verification", async (mode) => {
    const { files, candidates, candidate } = await prepared();
    if (mode === PublicationMode.ReplaceExisting) files.files.set(target, Buffer.from("old entry"));
    const result = await candidates.publish(candidate, target, mode);
    expect(result).toMatchObject({ status: "published", error: null });
    expect(files.files.get(target)).toEqual(data);
    expect(files.calls).toContain(`publish:${mode}`);
    const publishIndex = files.calls.indexOf(`publish:${mode}`);
    expect(files.calls[publishIndex + 1]).toBe(`open:${target}`);
    expect(files.calls.at(-1)).toBe("close");
    expect(files.handles.size).toBe(0);
  });

  it("preserves the old entry and candidate if create-only publication is unchanged", async () => {
    const { files, candidates, candidate } = await prepared();
    files.files.set(target, Buffer.from("old entry"));
    expect(await candidates.publish(candidate, target, PublicationMode.CreateOnly)).toMatchObject({ status: "unchanged", error: { code: "target_exists" } });
    expect(files.files.get(target)?.toString()).toBe("old entry");
    expect(files.files.get(source)).toEqual(data);
    expect(files.calls.filter((call) => call.startsWith("publish:"))).toHaveLength(1);
  });

  it("does not downgrade a contradictory uncertain platform error to unchanged", async () => {
    const { files, candidates, candidate } = await prepared();
    files.faults.set("publish:replace_existing", error("publication_conflict", WriteOutcome.Uncertain));
    expect(await candidates.publish(candidate, target, PublicationMode.ReplaceExisting)).toMatchObject({ status: "uncertain", error: { code: "publication_conflict", write_outcome: "uncertain" } });
    expect(files.calls.filter((call) => call.startsWith("publish:"))).toHaveLength(1);
  });

  it("rejects candidate tampering before publication without touching the old entry", async () => {
    const { files, candidates, candidate } = await prepared();
    files.files.set(source, Buffer.alloc(data.length));
    files.files.set(target, Buffer.from("old entry"));
    expect(await candidates.publish(candidate, target, PublicationMode.ReplaceExisting)).toMatchObject({ status: "unchanged", error: { phase: "pre_publish_verify", code: "hash_mismatch" } });
    expect(files.calls.some((call) => call.startsWith("publish:"))).toBe(false);
    expect(files.files.get(target)?.toString()).toBe("old entry");
  });

  it.each([
    [false, CandidatePhase.Open, CandidatePhase.PrePublishOpen],
    [false, CandidatePhase.Read, CandidatePhase.PrePublishRead],
    [false, CandidatePhase.Verify, CandidatePhase.PrePublishVerify],
    [false, CandidatePhase.Close, CandidatePhase.PrePublishClose],
    [true, CandidatePhase.Open, CandidatePhase.PostPublishOpen],
    [true, CandidatePhase.Read, CandidatePhase.PostPublishRead],
    [true, CandidatePhase.Verify, CandidatePhase.PostPublishVerify],
    [true, CandidatePhase.Close, CandidatePhase.PostPublishClose],
  ] as const)("maps verification failure to %s/%s/%s and keeps platform codes", async (afterPublish, phase, expectedPhase) => {
    const { files, candidates, candidate } = await prepared();
    const failVerification = () => {
      if (phase === CandidatePhase.Verify) files.files.set(afterPublish ? target : source, Buffer.alloc(data.length));
      else files.faults.set(phase, error("external_native_failure"));
    };
    if (afterPublish) files.onPublish = failVerification;
    else failVerification();
    expect(await candidates.publish(candidate, target, PublicationMode.ReplaceExisting)).toMatchObject({
      status: afterPublish ? PublicationStatus.Uncertain : PublicationStatus.Unchanged,
      error: { phase: expectedPhase, code: phase === CandidatePhase.Verify ? CandidateErrorCode.HashMismatch : "external_native_failure" },
    });
    expect(files.calls.filter((call) => call.startsWith("publish:"))).toHaveLength(afterPublish ? 1 : 0);
  });

  it("retains uncertain publication even when target bytes happen to match and never retries it", async () => {
    const { files, candidates, candidate } = await prepared();
    files.publicationStatus = PublicationStatus.Uncertain;
    files.copyOnUncertain = true;
    expect(await candidates.publish(candidate, target, PublicationMode.ReplaceExisting)).toMatchObject({ status: "uncertain", error: { write_outcome: "uncertain" } });
    expect(files.files.get(target)).toEqual(data);
    expect(files.files.get(source)).toEqual(data);
    expect(files.calls).not.toContain(`open:${target}`);
    expect(await candidates.publish(candidate, target, PublicationMode.ReplaceExisting)).toMatchObject({ status: "uncertain", error: { code: "publication_requires_reconciliation" } });
    expect(files.calls.filter((call) => call.startsWith("publish:"))).toHaveLength(1);
  });

  it.each(["tamper", "open_fault"])("keeps post-publication %s as uncertain", async (failure) => {
    const { files, candidates, candidate } = await prepared();
    files.onPublish = () => {
      if (failure === "tamper") files.files.set(target, Buffer.alloc(data.length));
      else files.faults.set(`open:${target}`, error("open_failed"));
    };
    expect(await candidates.publish(candidate, target, PublicationMode.ReplaceExisting)).toMatchObject({ status: "uncertain", error: { code: failure === "tamper" ? "hash_mismatch" : "open_failed", write_outcome: "uncertain" } });
    expect(files.calls.filter((call) => call.startsWith("publish:"))).toHaveLength(1);
  });

  it("keeps a target verification close failure uncertain even when its bytes match", async () => {
    const { files, candidates, candidate } = await prepared();
    files.closeFailureAt = files.closeCount + 2;
    expect(await candidates.publish(candidate, target, PublicationMode.ReplaceExisting)).toMatchObject({ status: "uncertain", error: { phase: "post_publish_close", code: "close_failed" } });
    expect(files.files.get(target)).toEqual(data);
  });

  it("keeps thrown publication uncertain and preserves the candidate", async () => {
    const { files, candidates, candidate } = await prepared();
    files.throws.add("publish:replace_existing");
    expect(await candidates.publish(candidate, target, PublicationMode.ReplaceExisting)).toMatchObject({ status: "uncertain", error: { phase: "publish", code: "file_port_threw" } });
    expect(files.files.get(source)).toEqual(data);
  });

  it("rejects unissued references, identical paths, and other parent directories", async () => {
    const { files, candidates, candidate } = await prepared();
    expect(await candidates.publish({ ...candidate, path: "journal/missing" }, target, PublicationMode.CreateOnly)).toMatchObject({ status: "unchanged", error: { code: "candidate_not_ready" } });
    expect(await candidates.publish(candidate, source.toUpperCase(), PublicationMode.ReplaceExisting)).toMatchObject({ status: "unchanged", error: { code: "invalid_publication_target" } });
    expect(await candidates.publish(candidate, "other/entry.json", PublicationMode.CreateOnly)).toMatchObject({ status: "unchanged", error: { code: "invalid_publication_target" } });
    expect(files.calls.some((call) => call.startsWith("publish:"))).toBe(false);
  });

  it.each(["JOURNAL/entry.json", "Journal/entry.json"])("rejects a parent directory that differs only by case: %s", async (targetPath) => {
    const { files, candidates, candidate } = await prepared();
    files.files.set(targetPath, Buffer.from("old entry"));
    const callsBefore = [...files.calls];
    expect(await candidates.publish(candidate, targetPath, PublicationMode.ReplaceExisting)).toMatchObject({ status: "unchanged", error: { code: "invalid_publication_target", write_outcome: "not_started" } });
    expect(files.calls).toEqual(callsBefore);
    expect(files.files.get(source)).toEqual(data);
    expect(files.files.get(targetPath)?.toString()).toBe("old entry");
  });

  it.each(["journal/entry.json", "journal\\entry.json", "journal/ENTRY.json"])("publishes when normalized parent paths match exactly: %s", async (targetPath) => {
    const { files, candidates, candidate } = await prepared();
    expect(await candidates.publish(candidate, targetPath, PublicationMode.CreateOnly)).toMatchObject({ status: "published", error: null });
    expect(files.files.get(targetPath)).toEqual(data);
    expect(files.calls.filter((call) => call.startsWith("publish:"))).toEqual(["publish:create_only"]);
  });

  it("allows only one concurrent publication of a prepared reference", async () => {
    const { files, candidates, candidate } = await prepared();
    const results = await Promise.all([candidates.publish(candidate, target, PublicationMode.CreateOnly), candidates.publish(candidate, target, PublicationMode.CreateOnly)]);
    expect(results.map((result) => result.status)).toEqual(["published", "unchanged"]);
    expect(files.calls.filter((call) => call.startsWith("publish:"))).toHaveLength(1);
  });
});
