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
import { createJournalPublication, fileHash, jsonLine, missingPublicationFileFault } from "../fixtures/journal-publication.js";
import { SourceEvidenceReason } from "../../src/infrastructure/persistence/source-evidence-types.js";

const segment = fixtureId(960), activePath = "数据/active.jsonl";
const fault: PlatformFault = { operation: "file", phase: "read", code: "injected", platform_code: null, message: "Injected file fault.", write_outcome: WriteOutcome.NotStarted };
class Files implements JournalReadPort {
  readonly handles = new Map<symbol, string>();
  readonly opened: string[] = [];
  closed = 0; chunkCap = 31; failRead = false; failClose = false; maxRequested = 0;
  failReadPath: string | null = null; failClosePath: string | null = null; zeroProgressPath: string | null = null;
  constructor(readonly data: Record<string, Uint8Array>) {}
  async open(path: string): Promise<FileResult<FileHandle>> {
    this.opened.push(path);
    if (!this.data[path]) return { status: FileStatus.Fault, error: missingPublicationFileFault() };
    const handle = { id: Symbol(path) }; this.handles.set(handle.id, path);
    return { status: FileStatus.Ok, value: handle };
  }
  async read(handle: FileHandle, input: { offset: number; max_bytes: number }): Promise<FileResult<{ bytes: Uint8Array; eof: boolean }>> {
    this.maxRequested = Math.max(this.maxRequested, input.max_bytes);
    const path = this.handles.get(handle.id)!;
    if (this.failRead || this.failReadPath === path) return { status: FileStatus.Fault, error: fault };
    if (this.zeroProgressPath === path) return { status: FileStatus.Ok, value: { bytes: new Uint8Array(), eof: false } };
    const data = this.data[path]!;
    const bytes = data.subarray(input.offset, input.offset + Math.min(input.max_bytes, this.chunkCap));
    return { status: FileStatus.Ok, value: { bytes, eof: input.offset + bytes.length >= data.length } };
  }
  async close(handle: FileHandle): Promise<FileResult<void>> {
    this.closed += 1;
    if (this.failClose || this.failClosePath === this.handles.get(handle.id)) return { status: FileStatus.Fault, error: { ...fault, operation: "close" } };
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
  { name: "代次 JSON", alter(s) { s.files[s.manifest.generation_path] = Buffer.from("changed\n"); },
    phase: PublicationReadPhase.Generation, code: PublicationReadCode.InvalidJson },
  { name: "代次身份", alter(s) { s.generation.generation_id = fixtureId(970); s.refresh(); },
    phase: PublicationReadPhase.Generation, code: PublicationReadCode.GenerationMismatch },
  { name: "段序号", alter(s) { s.generation.active_segment.first_record_seq = 2; s.refresh(); },
    phase: PublicationReadPhase.Generation, code: PublicationReadCode.InvalidReferences },
  { name: "引用路径", alter(s) { s.generation.baseline.path = "../escape"; s.refresh(); },
    phase: PublicationReadPhase.Generation, code: PublicationReadCode.InvalidReferences },
  { name: "基线行边界", alter(s) { s.files[s.generation.baseline.path] = Buffer.from("changed\n"); },
    phase: PublicationReadPhase.Baseline, code: PublicationReadCode.InvalidBaseline },
];
describe("已发布入口的只读日志装配", () => {
  it("恢复时接受结构有效且摘要不符的代次与基线", async () => {
    const s = createJournalPublication(segment, activePath);
    const header = Buffer.from(s.files[s.generation.baseline.path]!).subarray(0, Buffer.from(s.files[s.generation.baseline.path]!).indexOf(10) + 1);
    const bytes = Buffer.concat([header, jsonLine({ kind: "footer", entity_count: 0, index_count: 0, content_sha256: "f".repeat(64) })]);
    s.generation.baseline.sha256 = "e".repeat(64);
    s.refresh();
    s.files[PUBLICATION_MANIFEST_PATH] = jsonLine({ ...s.manifest, generation_hash: "d".repeat(64) });
    s.files[s.generation.baseline.path] = bytes;
    const reader = new PublishedJournalReader(new Files({ ...s.files, [activePath]: new Uint8Array() }), 2);
    expect(await reader.read()).toMatchObject({ status: "verified_prefix" });
  });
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
    expect(files.opened).toHaveLength(6);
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
  it("非零边界指向空基线时拒绝继续", async () => {
    const source = createJournalPublication(segment, activePath);
    source.generation.baseline.through_record_seq = 1; source.generation.baseline.through_record_hash = "1".repeat(64);
    source.generation.active_segment.first_record_seq = 2; source.generation.active_segment.prev_record_hash = "1".repeat(64); source.refresh();
    const files = new Files(source.files);
    expect(await new PublishedJournalReader(files, 2).read()).toMatchObject({ status: "rejected", error: { phase: "baseline", code: "invalid_baseline" } });
    expect(files.opened).toContain(source.generation.baseline.path);
    expect(files.opened).not.toContain(activePath);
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

function isolatedPublication(empty = false) {
  const { first, second } = lines(), prefix = empty ? Buffer.alloc(0) : first.bytes;
  const tail = Buffer.from('{"未完成":"内容'), source = createJournalPublication(empty ? segment : fixtureId(966), activePath);
  const original = Buffer.concat([prefix, tail]);
  const evidence = { evidence_id: fixtureId(980), segment_id: empty ? fixtureId(981) : segment,
    source_path: "证据/original.jsonl", source_byte_length: original.length, source_sha256: fileHash(original),
    first_record_seq: 1, prev_record_hash: GENESIS_HASH, valid_prefix_bytes: prefix.length,
    last_record_seq: empty ? 0 : 1, last_record_hash: empty ? GENESIS_HASH : first.record.record_hash,
    tail_path: "证据/tail.bin", tail_byte_length: tail.length, tail_sha256: fileHash(tail), reason: SourceEvidenceReason.IncompleteTail };
  source.generation.source_evidence.push(evidence);
  if (!empty) {
    source.generation.closed_segments.push({ path: "数据/replacement.jsonl", segment_id: segment, first_record_seq: 1,
      prev_record_hash: GENESIS_HASH, last_record_seq: 1, last_record_hash: first.record.record_hash,
      byte_length: prefix.length, sha256: fileHash(prefix), source_evidence_id: evidence.evidence_id });
    source.generation.active_segment.first_record_seq = 2;
    source.generation.active_segment.prev_record_hash = first.record.record_hash;
    source.files["数据/replacement.jsonl"] = prefix;
  }
  source.files[activePath] = empty ? first.bytes : second.bytes;
  source.files[evidence.source_path] = original; source.files[evidence.tail_path] = tail; source.refresh();
  return { source, evidence, prefix, tail };
}
type Isolated = ReturnType<typeof isolatedPublication>;
const changedEvidence: { name: string; alter(fixture: Isolated): void }[] = [
  { name: "原文件前缀与替代段不同", alter({ source, evidence }) {
    const bytes = Buffer.from(source.files[evidence.source_path]!); bytes[0] = 33;
    source.files[evidence.source_path] = bytes; evidence.source_sha256 = fileHash(bytes);
  } },
  { name: "独立尾证据与原尾不同", alter({ source, evidence }) {
    const bytes = Buffer.from(source.files[evidence.tail_path]!); bytes[0] = 33; source.files[evidence.tail_path] = bytes;
  } },
];
const invalidEvidenceReferences: { name: string; alter(fixture: Isolated): void }[] = [
  { name: "关联证据不存在", alter({ source }) { source.generation.closed_segments[0]!.source_evidence_id = fixtureId(982); } },
  { name: "证据ID重复", alter({ source, evidence }) {
    source.generation.source_evidence.push({ ...evidence, segment_id: fixtureId(982), source_path: "证据/other.jsonl", tail_path: "证据/other.bin" });
  } },
  { name: "证据路径复用基线路径", alter({ source, evidence }) { evidence.source_path = source.generation.baseline.path.replaceAll("/", "\\"); } },
  { name: "证据末边界与替代段不同", alter({ evidence }) { evidence.last_record_seq += 1; } },
];
describe("已发布尾隔离证据", () => {
  it.each([false, true])("验证证据后开放恢复源，空前缀=%s", async empty => {
    const { source, evidence } = isolatedPublication(empty), files = new Files(source.files), reader = new PublishedJournalReader(files, 2);
    const result = await reader.read();
    expect(result).toMatchObject({ status: "verified_prefix", last_verified_boundary: { record_seq: empty ? 1 : 2 } });
    expect(result.segments).toHaveLength(empty ? 1 : 2);
    expect(files.opened.indexOf(evidence.source_path)).toBeLessThan(files.opened.indexOf(activePath));
    expect(files.opened.indexOf(evidence.tail_path)).toBeLessThan(files.opened.indexOf(activePath));
    expect(files.handles.size).toBe(0);
    expect(() => reader.recoverySource()).not.toThrow();
  });
  it("按声明长度流式验证超过元数据上限的证据", async () => {
    const { source, evidence, prefix } = isolatedPublication(), tail = Buffer.alloc(PUBLICATION_FILE_LIMIT + 97, 122);
    const original = Buffer.concat([prefix, tail]);
    source.files[evidence.source_path] = original; source.files[evidence.tail_path] = tail;
    evidence.source_byte_length = original.length; evidence.source_sha256 = fileHash(original);
    evidence.tail_byte_length = tail.length; evidence.tail_sha256 = fileHash(tail); source.refresh();
    const files = new Files(source.files); files.chunkCap = 32767;
    expect((await new PublishedJournalReader(files, 2).read()).status).toBe("verified_prefix");
    expect(files.maxRequested).toBeLessThanOrEqual(65536);
    expect(files.handles.size).toBe(0);
  });
  it.each(changedEvidence)("$name时仍读取结构有效的日志", async ({ alter }) => {
    const fixture = isolatedPublication(); alter(fixture); fixture.source.refresh();
    const reader = new PublishedJournalReader(new Files(fixture.source.files), 2);
    expect(await reader.read()).toMatchObject({ status: "verified_prefix", last_verified_boundary: { record_seq: 2 } });
  });
  it("尾片段含 LF 时停止读取", async () => {
    const fixture = isolatedPublication(), { source, evidence, prefix, tail } = fixture;
    const bytes = Buffer.from(tail); bytes[bytes.length - 1] = 10;
    const original = Buffer.concat([prefix, bytes]);
    source.files[evidence.tail_path] = bytes; source.files[evidence.source_path] = original;
    evidence.tail_sha256 = fileHash(bytes); evidence.source_sha256 = fileHash(original); source.refresh();
    const files = new Files(fixture.source.files), reader = new PublishedJournalReader(files, 2);
    expect(await reader.read()).toMatchObject({ status: "rejected", last_verified_boundary: null, error: {
      phase: "source_evidence", path: evidence.source_path, code: "invalid_evidence" } });
    expect(files.opened).not.toContain(activePath);
    expect(files.handles.size).toBe(0);
    expect(() => reader.recoverySource()).toThrow();
  });
  it.each(invalidEvidenceReferences)("$name时拒绝代次", async ({ alter }) => {
    const fixture = isolatedPublication(); alter(fixture); fixture.source.refresh();
    const files = new Files(fixture.source.files);
    expect(await new PublishedJournalReader(files, 2).read()).toMatchObject({ status: "rejected", error: { phase: "generation", code: "invalid_references" } });
    expect(files.opened).not.toContain(activePath);
    expect(files.handles.size).toBe(0);
  });
  it("空前缀的末边界必须位于已发布链上", async () => {
    const { source, evidence } = isolatedPublication(true);
    evidence.first_record_seq = 2; evidence.last_record_seq = 1; source.refresh();
    expect(await new PublishedJournalReader(new Files(source.files), 2).read()).toMatchObject({ status: "rejected", error: { code: "invalid_references" } });
  });
  it("原文件读取与关闭同时失败时保留两个错误", async () => {
    const { source, evidence } = isolatedPublication(), files = new Files(source.files);
    files.failReadPath = evidence.source_path; files.failClosePath = evidence.source_path;
    expect(await new PublishedJournalReader(files, 2).read()).toMatchObject({ status: "rejected", error: {
      phase: "source_evidence", path: evidence.source_path, detail: { code: "read_failed", close_fault: { operation: "close" } } } });
    expect(files.closed).toBe(4);
    expect(files.opened).not.toContain(activePath);
  });
  it("原文件短于声明长度时关闭句柄并停止读取", async () => {
    const { source, evidence } = isolatedPublication();
    source.files[evidence.source_path] = source.files[evidence.source_path]!.subarray(0, -1);
    const files = new Files(source.files);
    expect(await new PublishedJournalReader(files, 2).read()).toMatchObject({ status: "rejected", error: {
      phase: "source_evidence", detail: { code: "length_mismatch" } } });
    expect(files.handles.size).toBe(0);
    expect(files.opened).not.toContain(activePath);
  });
  it("原文件非EOF零进展时关闭句柄并拒绝恢复", async () => {
    const { source, evidence } = isolatedPublication(), files = new Files(source.files);
    files.zeroProgressPath = evidence.source_path;
    const reader = new PublishedJournalReader(files, 2);
    expect(await reader.read()).toMatchObject({ status: "rejected", error: { phase: "source_evidence", detail: { code: "no_progress" } } });
    expect(files.handles.size).toBe(0);
    expect(() => reader.recoverySource()).toThrow();
  });
});
