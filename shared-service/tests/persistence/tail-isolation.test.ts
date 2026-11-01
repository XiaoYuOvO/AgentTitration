import { describe, expect, it } from "vitest";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { FileStatus } from "../../src/ports/platform.js";
import type { FileHandle, FileResult, PlatformFault } from "../../src/ports/platform.js";
import { CandidatePhase } from "../../src/infrastructure/persistence/file-verification.js";
import { CandidatePreparationStatus } from "../../src/infrastructure/persistence/candidate-file.js";
import { PublicationReadStatus } from "../../src/infrastructure/persistence/publication-types.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { prepareTailIsolation } from "../../src/infrastructure/persistence/tail-isolation.js";
import type { TailIsolationFiles } from "../../src/infrastructure/persistence/tail-isolation-types.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createJournalPublication } from "../fixtures/journal-publication.js";

const sourcePath = "journal/torn.jsonl", prefixPath = "journal/prefix.jsonl", tailPath = "recovery/tail.bin";
const targets = { evidence_id: fixtureId(1004), replacement_path: prefixPath, tail_path: tailPath };
const fault = (phase: CandidatePhase): PlatformFault => ({ operation: phase, phase, code: "injected", platform_code: null,
  message: "Injected file failure.", write_outcome: WriteOutcome.Uncertain });
class Files implements TailIsolationFiles {
  readonly data = new Map<string, Buffer>();
  readonly handles = new Map<FileHandle, string>();
  readonly faults = new Map<string, PlatformFault>();
  readonly calls: { phase: CandidatePhase; path: string }[] = [];
  chunkCap = 97; maxRead = 0; maxAppend = 0; offsetDelta = 0;
  onSync: ((path: string) => void) | null = null;
  constructor(data: Record<string, Uint8Array>) { for (const [path, bytes] of Object.entries(data)) this.data.set(path, Buffer.from(bytes)); }
  private result<T>(phase: CandidatePhase, path: string, value: () => T): FileResult<T> {
    this.calls.push({ phase, path });
    const error = this.faults.get(`${phase}:${path}`);
    return error ? { status: FileStatus.Fault, error } : { status: FileStatus.Ok, value: value() };
  }
  private handle(path: string): FileHandle { const handle = { id: Symbol(path) }; this.handles.set(handle, path); return handle; }
  async open(path: string): Promise<FileResult<FileHandle>> {
    return this.result(CandidatePhase.Open, path, () => { if (!this.data.has(path)) throw new Error("Missing file."); return this.handle(path); });
  }
  openExisting(path: string): Promise<FileResult<FileHandle>> { return this.open(path); }
  async createExclusive(path: string): Promise<FileResult<FileHandle>> {
    return this.result(CandidatePhase.Create, path, () => {
      if (this.data.has(path)) throw new Error("Existing candidate.");
      this.data.set(path, Buffer.alloc(0)); return this.handle(path);
    });
  }
  async read(handle: FileHandle, input: { offset: number; max_bytes: number }): Promise<FileResult<{ bytes: Uint8Array; eof: boolean }>> {
    this.maxRead = Math.max(this.maxRead, input.max_bytes);
    const path = this.handles.get(handle)!;
    return this.result(CandidatePhase.Read, path, () => {
      const data = this.data.get(path)!, bytes = data.subarray(input.offset, input.offset + Math.min(this.chunkCap, input.max_bytes));
      return { bytes, eof: input.offset + bytes.length >= data.length };
    });
  }
  async appendFull(handle: FileHandle, input: { expected_offset: number; bytes: Uint8Array }): Promise<FileResult<{ start_offset: number; end_offset: number }>> {
    this.maxAppend = Math.max(this.maxAppend, input.bytes.byteLength);
    const path = this.handles.get(handle)!;
    return this.result(CandidatePhase.Append, path, () => {
      const previous = this.data.get(path)!;
      if (previous.length !== input.expected_offset) throw new Error("Wrong offset.");
      this.data.set(path, Buffer.concat([previous, input.bytes]));
      return { start_offset: previous.length, end_offset: previous.length + input.bytes.length + this.offsetDelta };
    });
  }
  async sync(handle: FileHandle): Promise<FileResult<void>> {
    const path = this.handles.get(handle)!;
    return this.result(CandidatePhase.Sync, path, () => this.onSync?.(path));
  }
  async close(handle: FileHandle): Promise<FileResult<void>> {
    const path = this.handles.get(handle)!;
    return this.result(CandidatePhase.Close, path, () => { this.handles.delete(handle); });
  }
}
function fixture(empty = false, count = 1) {
  const segment = fixtureId(1001), instance = fixtureId(1002), codec = createSimulationJournalCodec();
  const lines: Uint8Array[] = [];
  let hash = GENESIS_HASH;
  for (let seq = 1; seq <= (empty ? 0 : count); seq += 1) {
    const encoded = codec.encode({ event_type: JournalEventType.ProtocolRegistered, correlation: {}, payload: {
      fact_key: `registration-${seq}`, operation_id: fixtureId(3000 + seq), originating_service_instance_id: instance,
      originating_communication_generation: instance, observed_communication_generation: instance, pico_request_id: seq,
      observed_at: "2026-01-01T00:00:00Z", evidence_id: fixtureId(4000 + seq) } }, {
      segment_id: segment, record_seq: seq, event_id: fixtureId(5000 + seq), service_instance_id: instance,
      prev_record_hash: hash, recorded_at: "2026-01-01T00:00:00Z" });
    lines.push(encoded.bytes); hash = encoded.record.record_hash;
  }
  const prefix = Buffer.concat(lines), tail = Buffer.from('{"未完成":"内容'), original = Buffer.concat([prefix, tail]);
  const publication = createJournalPublication(segment, sourcePath), files = new Files({ ...publication.files, [sourcePath]: original });
  return { files, reader: new PublishedJournalReader(files, 2), prefix, tail, original, publication };
}
describe("尾隔离候选准备", () => {
  it.each([false, true])("分块复制并核对候选，空前缀=%s", async empty => {
    const env = fixture(empty, 120), read = await env.reader.read();
    expect(read.status).toBe("incomplete_tail");
    const manifest = Buffer.from(env.files.data.get("journal/manifest.json")!);
    const prepared = await prepareTailIsolation(env.reader, env.files, { ...targets, replacement_path: empty ? null : prefixPath });
    if (prepared.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(prepared));
    expect(prepared.evidence).toMatchObject({ source_byte_length: env.original.length, valid_prefix_bytes: env.prefix.length,
      last_record_seq: empty ? 0 : 120, reason: "incomplete_tail" });
    expect(prepared.replacement === null).toBe(empty);
    expect(env.files.data.get(prefixPath)).toEqual(empty ? undefined : env.prefix);
    expect(env.files.data.get(tailPath)).toEqual(env.tail);
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
    expect(env.files.data.get("journal/manifest.json")).toEqual(manifest);
    expect(env.files.handles.size).toBe(0);
    expect(env.files.maxRead).toBeLessThanOrEqual(65536);
    expect(env.files.maxAppend).toBeLessThanOrEqual(65536);
    expect(() => env.reader.recoverySource()).toThrow();
  });
  it("公开报告修改不改变私存来源，成功认领后不能重用", async () => {
    const env = fixture(), read = await env.reader.read();
    if (read.status !== PublicationReadStatus.IncompleteTail) throw new Error("Expected incomplete tail.");
    read.publication.generation.active_segment.path = "journal/injected.jsonl";
    Object.assign(read.segments.at(-1)!, { valid_prefix_bytes: 0, observed_bytes: 1 });
    const prepared = await prepareTailIsolation(env.reader, env.files, targets);
    expect(prepared).toMatchObject({ status: "prepared", evidence: { source_path: sourcePath, valid_prefix_bytes: env.prefix.length } });
    const calls = env.files.calls.length;
    expect(await prepareTailIsolation(env.reader, env.files, targets)).toMatchObject({ status: "failed", error: { code: "candidate_not_ready" }, candidates: [] });
    expect(env.files.calls).toHaveLength(calls);
  });
  it("未读取、伪造来源及其他文件会话不能认领", async () => {
    const env = fixture();
    expect((await prepareTailIsolation(env.reader, env.files, targets)).status).toBe("failed");
    expect((await prepareTailIsolation(Object.create(PublishedJournalReader.prototype) as PublishedJournalReader, env.files, targets)).status).toBe("failed");
    await env.reader.read();
    expect((await prepareTailIsolation(env.reader, new Files({}), targets)).status).toBe("failed");
    expect((await prepareTailIsolation(env.reader, env.files, targets)).status).toBe("prepared");
  });
  it("目标与原文件冲突时不消耗来源", async () => {
    const env = fixture(); await env.reader.read();
    expect(await prepareTailIsolation(env.reader, env.files, { ...targets, replacement_path: sourcePath })).toMatchObject({
      status: "failed", error: { code: "invalid_publication_target", write_outcome: "not_started" }, candidates: [] });
    expect((await prepareTailIsolation(env.reader, env.files, targets)).status).toBe("prepared");
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
  });
  it("已有候选文件保持原值，不追加或覆盖", async () => {
    const env = fixture(); await env.reader.read();
    const existing = Buffer.from("existing bytes"); env.files.data.set(prefixPath, existing);
    expect((await prepareTailIsolation(env.reader, env.files, targets)).status).toBe("failed");
    expect(env.files.data.get(prefixPath)).toEqual(existing);
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
    expect(env.files.calls.some(call => call.phase === CandidatePhase.Append)).toBe(false);
    expect(env.files.handles.size).toBe(0);
  });
  it("原文件变化时保留候选并拒绝准备结果", async () => {
    const env = fixture(); await env.reader.read();
    const changed = Buffer.from(env.original); changed[0] = 33; env.files.data.set(sourcePath, changed);
    expect(await prepareTailIsolation(env.reader, env.files, targets)).toMatchObject({ status: "failed", path: sourcePath,
      error: { code: "hash_mismatch", write_outcome: "uncertain" } });
    expect(env.files.data.get(sourcePath)).toEqual(changed);
    expect(env.files.data.has(prefixPath)).toBe(true);
    expect(env.files.data.has(tailPath)).toBe(true);
    expect(env.files.handles.size).toBe(0);
  });
  it.each([CandidatePhase.Append, CandidatePhase.Sync])("%s失败时保留文件与平台错误", async phase => {
    const env = fixture(); await env.reader.read();
    env.files.faults.set(`${phase}:${prefixPath}`, fault(phase));
    expect(await prepareTailIsolation(env.reader, env.files, targets)).toMatchObject({ status: "failed", path: prefixPath,
      error: { phase, platform_fault: fault(phase), write_outcome: "uncertain" } });
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
    expect(env.files.data.has(prefixPath)).toBe(true);
    expect(env.files.handles.size).toBe(0);
  });
  it("追加回执偏移不符时拒绝准备结果", async () => {
    const env = fixture(); await env.reader.read(); env.files.offsetDelta = 1;
    expect(await prepareTailIsolation(env.reader, env.files, targets)).toMatchObject({ status: "failed", error: { phase: "append", code: "offset_mismatch" } });
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
  });
  it("同步后候选内容变化时重读拒绝", async () => {
    const env = fixture(); await env.reader.read();
    env.files.onSync = path => { if (path === tailPath) env.files.data.get(path)![0] = 33; };
    expect(await prepareTailIsolation(env.reader, env.files, targets)).toMatchObject({ status: "failed", path: tailPath, error: { code: "hash_mismatch" } });
    expect(env.files.handles.size).toBe(0);
  });
  it("候选关闭失败时不返回准备成功", async () => {
    const env = fixture(); await env.reader.read();
    env.files.faults.set(`${CandidatePhase.Close}:${prefixPath}`, fault(CandidatePhase.Close));
    expect(await prepareTailIsolation(env.reader, env.files, targets)).toMatchObject({ status: "failed", path: prefixPath,
      error: { phase: "close" }, close_faults: [{ path: prefixPath }] });
    expect(env.files.calls.some(call => call.phase === CandidatePhase.Open && call.path === prefixPath)).toBe(false);
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
  });
  it("追加错误和多个关闭错误分别保留", async () => {
    const env = fixture(); await env.reader.read();
    env.files.faults.set(`${CandidatePhase.Append}:${prefixPath}`, fault(CandidatePhase.Append));
    for (const path of [sourcePath, prefixPath]) env.files.faults.set(`${CandidatePhase.Close}:${path}`, fault(CandidatePhase.Close));
    const failed = await prepareTailIsolation(env.reader, env.files, targets);
    if (failed.status !== CandidatePreparationStatus.Failed) throw new Error("Expected failed preparation.");
    expect(failed.error).toMatchObject({ phase: "append", platform_fault: fault(CandidatePhase.Append), close_fault: fault(CandidatePhase.Close) });
    expect(failed.close_faults.map(entry => entry.path)).toEqual([prefixPath, sourcePath]);
    expect(failed.candidates.map(entry => entry.state)).toEqual(["created", "created"]);
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
  });
});
