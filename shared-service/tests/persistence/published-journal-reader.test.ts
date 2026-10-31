import { describe, expect, it } from "vitest";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { FileStatus } from "../../src/ports/platform.js";
import type { FileHandle, FileResult, PlatformFault } from "../../src/ports/platform.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import type { JournalReadPort } from "../../src/infrastructure/persistence/journal-segment-types.js";
import { PUBLICATION_FILE_LIMIT, PUBLICATION_MANIFEST_PATH, PublicationReadCode, PublicationReadPhase } from "../../src/infrastructure/persistence/publication-types.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createJournalPublication, fileHash, jsonLine } from "../fixtures/journal-publication.js";

const segment = fixtureId(960), activePath = "数据/active.jsonl";
const fault: PlatformFault = { operation: "file", phase: "read", code: "injected", platform_code: null, message: "Injected file fault.", write_outcome: WriteOutcome.NotStarted };
class Files implements JournalReadPort {
  readonly handles = new Map<symbol, string>();
  readonly opened: string[] = [];
  closed = 0; chunkCap = 31; failRead = false; failClose = false;
  constructor(readonly data: Record<string, Uint8Array>) {}
  async open(path: string): Promise<FileResult<FileHandle>> {
    this.opened.push(path);
    if (!this.data[path]) return { status: FileStatus.Fault, error: fault };
    const handle = { id: Symbol(path) }; this.handles.set(handle.id, path);
    return { status: FileStatus.Ok, value: handle };
  }
  async read(handle: FileHandle, input: { offset: number; max_bytes: number }): Promise<FileResult<{ bytes: Uint8Array; eof: boolean }>> {
    if (this.failRead) return { status: FileStatus.Fault, error: fault };
    const data = this.data[this.handles.get(handle.id)!]!;
    const bytes = data.subarray(input.offset, input.offset + Math.min(input.max_bytes, this.chunkCap));
    return { status: FileStatus.Ok, value: { bytes, eof: input.offset + bytes.length >= data.length } };
  }
  async close(handle: FileHandle): Promise<FileResult<void>> {
    this.closed += 1;
    if (this.failClose) return { status: FileStatus.Fault, error: { ...fault, operation: "close" } };
    this.handles.delete(handle.id);
    return { status: FileStatus.Ok, value: undefined };
  }
}
function lines() {
  const instance = fixtureId(961), codec = createSimulationJournalCodec();
  const draft = { event_type: JournalEventType.ProtocolRegistered, correlation: {}, payload: { fact_key: "registered", operation_id: fixtureId(962),
    originating_service_instance_id: instance, originating_communication_generation: instance, observed_communication_generation: instance,
    pico_request_id: 1, observed_at: "2026-01-01T00:00:00Z", evidence_id: fixtureId(963) } };
  const first = codec.encode(draft, { record_seq: 1, event_id: fixtureId(964), recorded_at: "2026-01-01T00:00:00Z",
    service_instance_id: instance, segment_id: segment, prev_record_hash: GENESIS_HASH });
  const second = codec.encode(draft, { record_seq: 2, event_id: fixtureId(965), recorded_at: "2026-01-01T00:00:01Z",
    service_instance_id: instance, segment_id: fixtureId(966), prev_record_hash: first.record.record_hash });
  return { first, second };
}
type Source = ReturnType<typeof createJournalPublication>;
const invalid: { name: string; alter(source: Source): void; phase: PublicationReadPhase; code: PublicationReadCode }[] = [
  { name: "代次文件哈希", alter(s) { s.files[s.manifest.generation_path] = Buffer.from("changed\n"); },
    phase: PublicationReadPhase.Generation, code: PublicationReadCode.HashMismatch },
  { name: "代次身份", alter(s) { s.generation.generation_id = fixtureId(970); s.refresh(); },
    phase: PublicationReadPhase.Generation, code: PublicationReadCode.GenerationMismatch },
  { name: "段序号", alter(s) { s.generation.active_segment.first_record_seq = 2; s.refresh(); },
    phase: PublicationReadPhase.Generation, code: PublicationReadCode.InvalidReferences },
  { name: "引用路径", alter(s) { s.generation.baseline.path = "../escape"; s.refresh(); },
    phase: PublicationReadPhase.Generation, code: PublicationReadCode.InvalidReferences },
  { name: "基线文件哈希", alter(s) { s.files[s.generation.baseline.path] = Buffer.from("changed\n"); },
    phase: PublicationReadPhase.Baseline, code: PublicationReadCode.HashMismatch },
  { name: "基线内容哈希", alter(s) {
    const header = Buffer.from(s.files[s.generation.baseline.path]!).subarray(0, Buffer.from(s.files[s.generation.baseline.path]!).indexOf(10) + 1);
    const bytes = Buffer.concat([header, jsonLine({ kind: "footer", entity_count: 0, index_count: 0, content_sha256: "f".repeat(64) })]);
    s.files[s.generation.baseline.path] = bytes; s.generation.baseline.sha256 = fileHash(bytes); s.refresh();
  }, phase: PublicationReadPhase.Baseline, code: PublicationReadCode.InvalidBaseline },
];
describe("已发布入口的只读日志装配", () => {
  it("只在完整读取并关闭后交出封存的恢复源", async () => {
    const source = createJournalPublication(segment, activePath), { first } = lines();
    const reader = new PublishedJournalReader(new Files({ ...source.files, [activePath]: first.bytes }), 2);
    expect(() => reader.recoverySource()).toThrow("not complete");
    const pending = reader.read();
    expect(() => reader.recoverySource()).toThrow("not complete");
    expect((await pending).status).toBe("verified_prefix");
    const replay = reader.recoverySource();
    expect(replay.status().last_verified_boundary).toEqual(reader.status().last_verified_boundary);
    expect(() => replay.consumeLine(first.bytes, segment)).toThrow("sealed");
    expect(reader.status().error).toBeNull();
  });
  it("尾片段和坏行均保留查询前缀并拒绝交接", async () => {
    const source = createJournalPublication(segment, activePath), { first } = lines();
    for (const ending of [Buffer.from('{"tail"'), Buffer.from("{broken}\n")]) {
      const reader = new PublishedJournalReader(new Files({ ...source.files, [activePath]: Buffer.concat([first.bytes, ending]) }), 2);
      expect((await reader.read()).status).not.toBe("verified_prefix");
      expect(reader.status().last_verified_boundary?.record_seq).toBe(1);
      expect(() => reader.recoverySource()).toThrow("not complete");
    }
  });
  it("从固定入口读取复用的初始基线，再验证连续两段", async () => {
    const source = createJournalPublication(fixtureId(966), activePath), { first, second } = lines();
    source.generation.closed_segments = [{ path: "数据/closed.jsonl", segment_id: segment, first_record_seq: 1,
      prev_record_hash: GENESIS_HASH, byte_length: first.bytes.length, sha256: fileHash(first.bytes), last_record_seq: 1, last_record_hash: first.record.record_hash }];
    source.generation.active_segment.first_record_seq = 2; source.generation.active_segment.prev_record_hash = first.record.record_hash;
    source.generation.previous_generation_id = source.generation.generation_id;
    source.generation.generation_id = fixtureId(971); source.manifest.generation_id = fixtureId(971); source.refresh();
    const files = new Files({ ...source.files, "数据/closed.jsonl": first.bytes, [activePath]: second.bytes });
    const reader = new PublishedJournalReader(files, 2), result = await reader.read();
    expect(result).toMatchObject({ status: "verified_prefix", publication: { generation: { generation_id: fixtureId(971) } },
      last_verified_boundary: { record_seq: 2, record_hash: second.record.record_hash, storage_epoch: 2 } });
    expect(result.segments).toHaveLength(2);
    expect(files.closed).toBe(5);
    expect(files.handles.size).toBe(0);
    expect(await reader.read()).toMatchObject({ status: "rejected", error: { code: "stopped" } });
    expect(files.opened).toHaveLength(5);
  });
  it.each(invalid)("$name错误时停止读取", async ({ alter, phase, code }) => {
    const source = createJournalPublication(segment, activePath); alter(source);
    const files = new Files({ ...source.files, [activePath]: new Uint8Array() });
    const reader = new PublishedJournalReader(files, 2);
    expect(await reader.read()).toMatchObject({ status: "rejected", error: { phase, code }, last_verified_boundary: null });
    expect(reader.status()).toMatchObject({ finished: true, error: { phase, code } });
    expect(files.opened).not.toContain(activePath);
    expect(files.handles.size).toBe(0);
  });
  it("非零基线明确返回未支持，不装入空状态继续", async () => {
    const source = createJournalPublication(segment, activePath);
    source.generation.baseline.through_record_seq = 1; source.generation.baseline.through_record_hash = "1".repeat(64);
    source.generation.active_segment.first_record_seq = 2; source.generation.active_segment.prev_record_hash = "1".repeat(64); source.refresh();
    const files = new Files(source.files);
    expect(await new PublishedJournalReader(files, 2).read()).toMatchObject({ status: "rejected", error: { phase: "baseline", code: "unsupported_baseline" } });
    expect(files.opened).toHaveLength(2);
  });
  it("manifest缺失时不扫描已有代次作为替代入口", async () => {
    const source = createJournalPublication(segment, activePath), files = new Files(source.files);
    delete source.files[PUBLICATION_MANIFEST_PATH];
    expect(await new PublishedJournalReader(files, 2).read()).toMatchObject({ status: "rejected", error: { phase: "manifest", code: "file_failed" } });
    expect(files.opened).toEqual([PUBLICATION_MANIFEST_PATH]);
  });
  it("重复JSON键会失败，不静默采用最后一个值", async () => {
    const source = createJournalPublication(segment, activePath);
    source.files[PUBLICATION_MANIFEST_PATH] = Buffer.from(`{"generation_id":"${source.manifest.generation_id}",${jsonLine(source.manifest).toString().slice(1)}`);
    expect(await new PublishedJournalReader(new Files(source.files), 2).read()).toMatchObject({ status: "rejected", error: { phase: "manifest", code: "invalid_json" } });
  });
  it("坏段保留已验证记录和失败阶段", async () => {
    const source = createJournalPublication(segment, activePath), { first } = lines();
    const reader = new PublishedJournalReader(new Files({ ...source.files, [activePath]: Buffer.concat([first.bytes, Buffer.from("{broken}\n")]) }), 2);
    expect(await reader.read()).toMatchObject({ status: "rejected", last_verified_boundary: { record_seq: 1 },
      error: { phase: "segments", path: activePath, code: "segment_failed", detail: { code: "invalid_record" } } });
    expect(reader.status().last_verified_boundary?.record_seq).toBe(1);
  });
  it("读取与关闭同时失败时保留两个错误", async () => {
    const source = createJournalPublication(segment, activePath), files = new Files(source.files);
    files.failRead = true; files.failClose = true;
    expect(await new PublishedJournalReader(files, 2).read()).toMatchObject({ status: "rejected", error: {
      phase: "manifest", detail: { code: "read_failed", platform_fault: fault, close_fault: { operation: "close" } } } });
    expect(files.closed).toBe(1);
  });
  it("入口读取受文件上限约束并关闭句柄", async () => {
    const files = new Files({ [PUBLICATION_MANIFEST_PATH]: Buffer.alloc(PUBLICATION_FILE_LIMIT + 1, 32) }); files.chunkCap = 65536;
    expect(await new PublishedJournalReader(files, 2).read()).toMatchObject({ status: "rejected", error: { detail: { code: "file_limit" } } });
    expect(files.closed).toBe(1);
  });
});
