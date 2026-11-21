import { describe, expect, it } from "vitest";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { FileStatus, PublicationStatus } from "../../src/ports/platform.js";
import type { CreateOnlyPublicationInput, FileHandle, FileResult, PlatformFault, PublicationResult } from "../../src/ports/platform.js";
import { CandidatePhase } from "../../src/infrastructure/persistence/file-verification.js";
import { CandidatePreparationStatus } from "../../src/infrastructure/persistence/candidate-file.js";
import { PublicationReadStatus } from "../../src/infrastructure/persistence/publication-types.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { prepareTailQuarantine } from "../../src/infrastructure/persistence/tail-quarantine.js";
import type { TailPublicationFiles } from "../../src/infrastructure/persistence/tail-publication-types.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createJournalPublication, fileHash, missingPublicationFileFault } from "../fixtures/journal-publication.js";
import { prepareTailPublication, prepareCompletePublication, publishRecoveryPublication } from "../../src/infrastructure/persistence/tail-publication.js";
import { createTailPublicationPlan, createCompletePublicationPlan } from "../../src/infrastructure/persistence/tail-publication-plan.js";
import { readPublicationChain, PUBLICATION_CHAIN_READ_LIMITS } from "../../src/infrastructure/persistence/read-publication-chain.js";
import { encodePublicationRecord, publicationRecordPath, readPublicationRecord, PUBLICATION_CHAIN_LIMITS } from "../../src/infrastructure/persistence/publication-record.js";
import { PublicationReadCode } from "../../src/infrastructure/persistence/publication-types.js";
import { jsonLine } from "../fixtures/journal-publication.js";

const sourcePath = "journal/torn.jsonl", prefixPath = "journal/prefix.jsonl", tailPath = "recovery/tail.bin";
const targets = { evidence_id: fixtureId(1004), replacement_path: prefixPath, tail_path: tailPath };
const fault = (phase: CandidatePhase): PlatformFault => ({ operation: phase, phase, code: "injected", platform_code: null,
  message: "Injected file failure.", write_outcome: WriteOutcome.Uncertain });
class Files implements TailPublicationFiles {
  readonly data = new Map<string, Buffer>();
  readonly handles = new Map<FileHandle, string>();
  readonly faults = new Map<string, PlatformFault>();
  readonly calls: { phase: CandidatePhase; path: string }[] = [];
  chunkCap = 97; maxRead = 0; maxAppend = 0; offsetDelta = 0;
  onSync: ((path: string) => void) | null = null;
  readonly publications: CreateOnlyPublicationInput[] = [];
  onPublish: ((input: CreateOnlyPublicationInput) => PublicationResult) | null = null;
  async publishCreateOnly(input: CreateOnlyPublicationInput): Promise<PublicationResult> {
    this.publications.push(structuredClone(input));
    return this.onPublish ? this.onPublish(input) : this.move(input);
  }
  move(input: CreateOnlyPublicationInput): PublicationResult {
    const bytes = this.data.get(input.source_path)!;
    if (this.data.has(input.target_path) || input.expected_source?.byte_length !== bytes.length || input.expected_source.sha256 !== fileHash(bytes)) {
      return { status: PublicationStatus.Unchanged, error: { ...fault(CandidatePhase.Publish), write_outcome: WriteOutcome.NotStarted } };
    }
    this.data.set(input.target_path, Buffer.from(bytes)); this.data.delete(input.source_path);
    return { status: PublicationStatus.Published, error: null };
  }
  constructor(data: Record<string, Uint8Array>) { for (const [path, bytes] of Object.entries(data)) this.data.set(path, Buffer.from(bytes)); }
  private result<T>(phase: CandidatePhase, path: string, value: () => T): FileResult<T> {
    this.calls.push({ phase, path });
    const error = this.faults.get(`${phase}:${path}`);
    return error ? { status: FileStatus.Fault, error } : { status: FileStatus.Ok, value: value() };
  }
  private handle(path: string): FileHandle { const handle = { id: Symbol(path) }; this.handles.set(handle, path); return handle; }
  async open(path: string): Promise<FileResult<FileHandle>> {
    if (!this.data.has(path) && !this.faults.has(`${CandidatePhase.Open}:${path}`)) {
      this.calls.push({ phase: CandidatePhase.Open, path });
      return { status: FileStatus.Fault, error: missingPublicationFileFault() };
    }
    return this.result(CandidatePhase.Open, path, () => this.handle(path));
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
    const prepared = await prepareTailQuarantine(env.reader, env.files, { ...targets, replacement_path: empty ? null : prefixPath });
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
    const prepared = await prepareTailQuarantine(env.reader, env.files, targets);
    expect(prepared).toMatchObject({ status: "prepared", evidence: { source_path: sourcePath, valid_prefix_bytes: env.prefix.length } });
    const calls = env.files.calls.length;
    expect(await prepareTailQuarantine(env.reader, env.files, targets)).toMatchObject({ status: "failed", error: { code: "candidate_not_ready" }, candidates: [] });
    expect(env.files.calls).toHaveLength(calls);
  });
  it("未读取、伪造来源及其他文件会话不能认领", async () => {
    const env = fixture();
    expect((await prepareTailQuarantine(env.reader, env.files, targets)).status).toBe("failed");
    expect((await prepareTailQuarantine(Object.create(PublishedJournalReader.prototype) as PublishedJournalReader, env.files, targets)).status).toBe("failed");
    await env.reader.read();
    expect((await prepareTailQuarantine(env.reader, new Files({}), targets)).status).toBe("failed");
    expect((await prepareTailQuarantine(env.reader, env.files, targets)).status).toBe("prepared");
  });
  it("目标与原文件冲突时不消耗来源", async () => {
    const env = fixture(); await env.reader.read();
    expect(await prepareTailQuarantine(env.reader, env.files, { ...targets, replacement_path: sourcePath })).toMatchObject({
      status: "failed", error: { code: "invalid_publication_target", write_outcome: "not_started" }, candidates: [] });
    expect((await prepareTailQuarantine(env.reader, env.files, targets)).status).toBe("prepared");
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
  });
  it("已有候选文件保持原值，不追加或覆盖", async () => {
    const env = fixture(); await env.reader.read();
    const existing = Buffer.from("existing bytes"); env.files.data.set(prefixPath, existing);
    expect((await prepareTailQuarantine(env.reader, env.files, targets)).status).toBe("failed");
    expect(env.files.data.get(prefixPath)).toEqual(existing);
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
    expect(env.files.calls.some(call => call.phase === CandidatePhase.Append)).toBe(false);
    expect(env.files.handles.size).toBe(0);
  });
  it("原文件变化时保留候选并拒绝准备结果", async () => {
    const env = fixture(); await env.reader.read();
    const changed = Buffer.from(env.original); changed[0] = 33; env.files.data.set(sourcePath, changed);
    expect(await prepareTailQuarantine(env.reader, env.files, targets)).toMatchObject({ status: "failed", path: sourcePath,
      error: { code: "hash_mismatch", write_outcome: "uncertain" } });
    expect(env.files.data.get(sourcePath)).toEqual(changed);
    expect(env.files.data.has(prefixPath)).toBe(true);
    expect(env.files.data.has(tailPath)).toBe(true);
    expect(env.files.handles.size).toBe(0);
  });
  it.each([CandidatePhase.Append, CandidatePhase.Sync])("%s失败时保留文件与平台错误", async phase => {
    const env = fixture(); await env.reader.read();
    env.files.faults.set(`${phase}:${prefixPath}`, fault(phase));
    expect(await prepareTailQuarantine(env.reader, env.files, targets)).toMatchObject({ status: "failed", path: prefixPath,
      error: { phase, platform_fault: fault(phase), write_outcome: "uncertain" } });
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
    expect(env.files.data.has(prefixPath)).toBe(true);
    expect(env.files.handles.size).toBe(0);
  });
  it("追加回执偏移不符时拒绝准备结果", async () => {
    const env = fixture(); await env.reader.read(); env.files.offsetDelta = 1;
    expect(await prepareTailQuarantine(env.reader, env.files, targets)).toMatchObject({ status: "failed", error: { phase: "append", code: "offset_mismatch" } });
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
  });
  it("同步后候选内容变化时重读拒绝", async () => {
    const env = fixture(); await env.reader.read();
    env.files.onSync = path => { if (path === tailPath) env.files.data.get(path)![0] = 33; };
    expect(await prepareTailQuarantine(env.reader, env.files, targets)).toMatchObject({ status: "failed", path: tailPath, error: { code: "hash_mismatch" } });
    expect(env.files.handles.size).toBe(0);
  });
  it("候选关闭失败时不返回准备成功", async () => {
    const env = fixture(); await env.reader.read();
    env.files.faults.set(`${CandidatePhase.Close}:${prefixPath}`, fault(CandidatePhase.Close));
    expect(await prepareTailQuarantine(env.reader, env.files, targets)).toMatchObject({ status: "failed", path: prefixPath,
      error: { phase: "close" }, close_faults: [{ path: prefixPath }] });
    expect(env.files.calls.some(call => call.phase === CandidatePhase.Open && call.path === prefixPath)).toBe(false);
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
  });
  it("追加错误和多个关闭错误分别保留", async () => {
    const env = fixture(); await env.reader.read();
    env.files.faults.set(`${CandidatePhase.Append}:${prefixPath}`, fault(CandidatePhase.Append));
    for (const path of [sourcePath, prefixPath]) env.files.faults.set(`${CandidatePhase.Close}:${path}`, fault(CandidatePhase.Close));
    const failed = await prepareTailQuarantine(env.reader, env.files, targets);
    if (failed.status !== CandidatePreparationStatus.Failed) throw new Error("Expected failed preparation.");
    expect(failed.error).toMatchObject({ phase: "append", platform_fault: fault(CandidatePhase.Append), close_fault: fault(CandidatePhase.Close) });
    expect(failed.close_faults.map(entry => entry.path)).toEqual([prefixPath, sourcePath]);
    expect(failed.candidates.map(entry => entry.state)).toEqual(["created", "created"]);
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
  });
});

const publicationTargets = { generation_id: fixtureId(6001), generation_path: "journal/generations/isolated.json",
  active_segment_id: fixtureId(6002), active_segment_path: "journal/next.jsonl", publication_candidate_path: `journal/publications/.candidate-${fixtureId(6003)}.json` };
async function advanceFixture(env: ReturnType<typeof fixture>, generation_id: string) {
  const selected = await readPublicationChain(env.files);
  if (!selected.ok) throw new Error(JSON.stringify(selected.error));
  const generation = structuredClone(selected.publication.generation);
  generation.previous_generation_id = generation.generation_id; generation.generation_id = generation_id;
  const bytes = jsonLine(generation), manifest = { schema_version: 1 as const, generation_id,
    generation_path: `journal/generations/${generation_id}.json`, generation_hash: fileHash(bytes) };
  const publication_path = publicationRecordPath(selected.chain.publication_seq + 1);
  env.files.data.set(manifest.generation_path, bytes);
  env.files.data.set(publication_path, encodePublicationRecord({ schema_version: 1, publication_seq: selected.chain.publication_seq + 1,
    previous_publication_hash: selected.chain.publication_hash, previous_generation_id: selected.chain.manifest.generation_id, manifest }));
  return { manifest, publication_path };
}
async function preparedFixture(empty = false, published = false) {
  const env = fixture(empty);
  if (published) await advanceFixture(env, fixtureId(6010));
  await env.reader.read();
  const prepared = await prepareTailQuarantine(env.reader, env.files, { ...targets, replacement_path: empty ? null : prefixPath });
  if (prepared.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(prepared));
  return { ...env, prepared };
}
function nextRegistration(segment_id: string, prev_record_hash: string): Buffer {
  const instance = fixtureId(1002);
  return Buffer.from(createSimulationJournalCodec().encode({ event_type: JournalEventType.ProtocolRegistered, correlation: {}, payload: {
    fact_key: "next-registration", operation_id: fixtureId(7200), originating_service_instance_id: instance,
    originating_communication_generation: instance, observed_communication_generation: instance, pico_request_id: 2,
    observed_at: "2026-01-01T00:00:00Z", evidence_id: fixtureId(7201) } }, { segment_id, record_seq: 2,
    event_id: fixtureId(7202), service_instance_id: instance, prev_record_hash, recorded_at: "2026-01-01T00:00:00Z" }).bytes);
}
async function completeFixture(empty = false) {
  const env = fixture(empty);
  env.files.data.set(sourcePath, Buffer.from(env.prefix));
  const report = await env.reader.read();
  expect(report.status).toBe(PublicationReadStatus.VerifiedPrefix);
  return { ...env, report };
}
describe("完整前缀换代", () => {
  it.each([false, true])("保留原段并发布新空活动段，原活动段为空=%s", async empty => {
    const env = await completeFixture(empty);
    Object.assign(env.report.segments.at(-1)!, { observed_bytes: 999 });
    if (env.report.publication) env.report.publication.generation.active_segment.path = "modified-public-copy";
    const prepared = await prepareCompletePublication(env.reader, env.files, publicationTargets);
    if (prepared.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(prepared));
    expect(prepared.publication.generation.closed_segments).toHaveLength(empty ? 0 : 1);
    expect(prepared.publication.generation.source_evidence).toEqual([]);
    expect(prepared.publication.generation.active_segment.first_record_seq).toBe(empty ? 1 : 2);
    if (!empty) expect(prepared.publication.generation.closed_segments[0]).toMatchObject({ path: sourcePath,
      segment_id: env.publication.generation.active_segment.segment_id, byte_length: env.prefix.length, sha256: fileHash(env.prefix), last_record_seq: 1 });
    expect(await publishRecoveryPublication(prepared, env.files, Number.MAX_SAFE_INTEGER)).toMatchObject({ status: "unchanged", error: { code: "invalid_candidate_input" } });
    expect(env.files.publications).toHaveLength(0);
    const result = await publishRecoveryPublication(prepared, env.files, 4);
    if (result.status !== PublicationStatus.Published) throw new Error(JSON.stringify(result));
    expect(result.reader.status().last_verified_boundary?.record_seq ?? 0).toBe(empty ? 0 : 1);
    expect(() => result.reader.recoverySource()).not.toThrow();
    expect(env.files.data.get(sourcePath)).toEqual(env.prefix);
    expect(await prepareCompletePublication(env.reader, env.files, publicationTargets)).toMatchObject({ status: "failed", error: { code: "candidate_not_ready" } });
  });
  it("连续换代时空活动段继承旧末边界且不增加封闭段", async () => {
    const env = await completeFixture(), first = await prepareCompletePublication(env.reader, env.files, publicationTargets);
    if (first.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(first));
    const published = await publishRecoveryPublication(first, env.files, 3);
    if (published.status !== PublicationStatus.Published) throw new Error(JSON.stringify(published));
    const next = await prepareCompletePublication(published.reader, env.files, { generation_id: fixtureId(6800), generation_path: "journal/generations/next.json",
      active_segment_id: fixtureId(6801), active_segment_path: "journal/final.jsonl", publication_candidate_path: `journal/publications/.candidate-${fixtureId(6802)}.json` });
    if (next.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(next));
    expect(next.publication.generation.closed_segments).toHaveLength(1);
    expect(next.publication.generation.active_segment).toMatchObject({ first_record_seq: 2, prev_record_hash: first.publication.generation.active_segment.prev_record_hash });
    expect(await publishRecoveryPublication(next, env.files, 4)).toMatchObject({ status: "published", publication_path: publicationRecordPath(2) });
  });
  it("拒绝未完成、复制、错误会话和尾片段来源", async () => {
    const pending = fixture();
    expect(await prepareCompletePublication(pending.reader, pending.files, publicationTargets)).toMatchObject({ status: "failed", error: { code: "candidate_not_ready" } });
    await pending.reader.read();
    expect(await prepareCompletePublication(pending.reader, pending.files, publicationTargets)).toMatchObject({ status: "failed", error: { code: "candidate_not_ready" } });
    const env = await completeFixture(), copy = Object.assign(Object.create(PublishedJournalReader.prototype) as PublishedJournalReader, env.reader);
    expect(await prepareCompletePublication(copy, env.files, publicationTargets)).toMatchObject({ status: "failed", error: { code: "candidate_not_ready" } });
    expect(await prepareCompletePublication(env.reader, new Files({}), publicationTargets)).toMatchObject({ status: "failed", error: { code: "candidate_not_ready" } });
    expect((await prepareCompletePublication(env.reader, env.files, publicationTargets)).status).toBe(CandidatePreparationStatus.Prepared);
  });
  it.each([false, true])("来源变化后停止准备或发布，已准备=%s", async afterPrepare => {
    const env = await completeFixture();
    const prepared = afterPrepare ? await prepareCompletePublication(env.reader, env.files, publicationTargets) : null;
    env.files.data.set(sourcePath, Buffer.concat([env.prefix, env.tail]));
    if (prepared?.status === CandidatePreparationStatus.Prepared) {
      expect(await publishRecoveryPublication(prepared, env.files, 3)).toMatchObject({ status: "unchanged", reader: null, error: { code: "hash_mismatch" } });
    } else {
      expect(await prepareCompletePublication(env.reader, env.files, publicationTargets)).toMatchObject({ status: "failed", error: { code: "hash_mismatch" }, candidates: [] });
    }
    expect(env.files.publications).toHaveLength(0);
  });
  it.each([false, true])("业务仍合法但来源边界前进时拒绝准备或发布，已准备=%s", async afterPrepare => {
    const env = await completeFixture();
    const prepared = afterPrepare ? await prepareCompletePublication(env.reader, env.files, publicationTargets) : null;
    const bytes = nextRegistration(env.publication.generation.active_segment.segment_id, env.reader.status().last_verified_boundary!.record_hash);
    env.files.data.set(sourcePath, Buffer.concat([env.prefix, bytes]));
    expect(await new PublishedJournalReader(env.files, 3).read()).toMatchObject({ status: "verified_prefix", last_verified_boundary: { record_seq: 2 } });
    if (prepared?.status === CandidatePreparationStatus.Prepared) {
      expect(await publishRecoveryPublication(prepared, env.files, 3)).toMatchObject({ status: "unchanged", error: { code: "hash_mismatch" } });
    } else {
      expect(await prepareCompletePublication(env.reader, env.files, publicationTargets)).toMatchObject({ status: "failed", error: { code: "hash_mismatch" }, candidates: [] });
    }
    expect(env.files.publications).toHaveLength(0);
  });
  it.each(["generation_id", "active_segment_id", "generation_path"])("拒绝复用已保护的%s", async field => {
    const env = await completeFixture(), generation = env.publication.generation;
    const old: Record<string, string> = { generation_id: generation.generation_id,
      active_segment_id: generation.active_segment.segment_id, generation_path: generation.baseline.path };
    expect(await prepareCompletePublication(env.reader, env.files, { ...publicationTargets, [field]: old[field] })).toMatchObject({ status: "failed", candidates: [] });
    expect(env.files.calls.some(call => call.phase === CandidatePhase.Create)).toBe(false);
  });
  it.each(["candidate", "close", "advanced"])("完整来源的候选或发布后校验拒绝%s", async kind => {
    const env = await completeFixture(), prepared = await prepareCompletePublication(env.reader, env.files, publicationTargets);
    if (prepared.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(prepared));
    if (kind === "candidate") env.files.data.set(prepared.publication_candidate.path, Buffer.from("corrupt"));
    else if (kind === "close") env.files.faults.set(`${CandidatePhase.Close}:${prepared.publication_candidate.path}`, fault(CandidatePhase.Close));
    else env.files.onPublish = input => {
      const result = env.files.move(input);
      env.files.data.set(prepared.active_segment_file.path, nextRegistration(prepared.publication.generation.active_segment.segment_id,
        prepared.publication.generation.active_segment.prev_record_hash));
      return result;
    };
    const result = await publishRecoveryPublication(prepared, env.files, 3);
    if (kind === "advanced") {
      expect(result).toMatchObject({ status: "uncertain", reader: null, error: { phase: "post_publish_verify", code: "hash_mismatch" } });
      expect(await new PublishedJournalReader(env.files, 3).read()).toMatchObject({ status: "verified_prefix", last_verified_boundary: { record_seq: 2 } });
    } else {
      expect(result).toMatchObject({ status: "unchanged", reader: null });
      if (kind === "close") expect(result.error?.close_fault).toEqual(fault(CandidatePhase.Close));
      expect(env.files.publications).toHaveLength(0);
    }
  });
  it.each(["publication_bytes", "generation_bytes", "publication_seq"])("完整组合复用%s预算且无文件写入", async key => {
    const env = await completeFixture(), source = PublishedJournalReader.claimCompletePublication(env.reader, env.files);
    if (key === "publication_seq") Object.assign(source.provenance.tip, { publication_seq: PUBLICATION_CHAIN_LIMITS.max_records });
    else Object.assign(source.provenance, { [key]: key === "publication_bytes" ? PUBLICATION_CHAIN_LIMITS.max_bytes : PUBLICATION_CHAIN_READ_LIMITS.max_generation_bytes });
    const calls = env.files.calls.length;
    expect(() => createCompletePublicationPlan(source, publicationTargets)).toThrowError(expect.objectContaining({ code: PublicationReadCode.PublicationLimit }));
    expect(env.files.calls).toHaveLength(calls);
  });
  it("正常换代的不确定结果仍优先返回私存诊断", async () => {
    const env = await completeFixture(), prepared = await prepareCompletePublication(env.reader, env.files, publicationTargets);
    if (prepared.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(prepared));
    env.files.onPublish = () => ({ status: PublicationStatus.Uncertain, error: fault(CandidatePhase.Publish) });
    const result = await publishRecoveryPublication(prepared, env.files, 3);
    expect(result).toMatchObject({ status: "uncertain", reader: null });
    expect(await publishRecoveryPublication(prepared, env.files, NaN)).toEqual(result);
    expect(env.files.publications).toHaveLength(1);
  });
});
async function commitFixture(empty = false, published = false) {
  const env = await preparedFixture(empty, published);
  const bundle = await prepareTailPublication(env.prepared, env.files, publicationTargets);
  if (bundle.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(bundle));
  return { ...env, bundle };
}
async function secondCommitFixture() {
  const env = await commitFixture();
  const first = await publishRecoveryPublication(env.bundle, env.files, 3);
  if (first.status !== PublicationStatus.Published) throw new Error(JSON.stringify(first));
  const first_bytes = Buffer.from(env.files.data.get(env.bundle.publication_path)!);
  env.files.data.set(env.bundle.active_segment_file.path, Buffer.from('{"second_tail":'));
  const reader = new PublishedJournalReader(env.files, 4);
  expect((await reader.read()).status).toBe(PublicationReadStatus.IncompleteTail);
  const isolated = await prepareTailQuarantine(reader, env.files, { evidence_id: fixtureId(6500),
    replacement_path: null, tail_path: "recovery/tail2.bin" });
  if (isolated.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(isolated));
  const bundle = await prepareTailPublication(isolated, env.files, { generation_id: fixtureId(6501),
    generation_path: "journal/generations/second.json", active_segment_id: fixtureId(6502), active_segment_path: "journal/second.jsonl",
    publication_candidate_path: `journal/publications/.candidate-${fixtureId(6503)}.json` });
  if (bundle.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(bundle));
  return { ...env, bundle, first_bytes };
}
describe("尾隔离发布协调器", () => {
  it("完成两次连续隔离发布并保留首项字节", async () => {
    const env = await secondCommitFixture(), root = Buffer.from(env.files.data.get("journal/manifest.json")!);
    expect(await publishRecoveryPublication(env.bundle, env.files, 4)).toMatchObject({ status: "published", publication_path: publicationRecordPath(2) });
    expect(env.files.publications).toHaveLength(2);
    expect(env.files.data.get(publicationRecordPath(1))).toEqual(env.first_bytes);
    expect(env.files.data.get("journal/manifest.json")).toEqual(root);
    const chain = await readPublicationChain(env.files);
    expect(chain).toMatchObject({ ok: true, chain: { publication_seq: 2 } });
  });
  it.each([prefixPath, sourcePath, tailPath])("第二次发布前验证旧业务引用%s", async path => {
    const env = await secondCommitFixture();
    env.files.data.set(path, Buffer.from("corrupt"));
    expect(await publishRecoveryPublication(env.bundle, env.files, 4)).toMatchObject({ status: "unchanged", reader: null,
      publication_error: { code: expect.any(String) } });
    expect(env.files.publications).toHaveLength(1);
    expect(env.files.data.has(publicationRecordPath(2))).toBe(false);
    expect(env.files.data.get(publicationRecordPath(1))).toEqual(env.first_bytes);
  });
  it.each([[false, false], [true, false], [false, true]])("发布并返回真实读取器，空前缀=%s，已有后续代次=%s", async (empty, published) => {
    const env = await commitFixture(empty, published), root = Buffer.from(env.files.data.get("journal/manifest.json")!);
    const result = await publishRecoveryPublication(env.bundle, env.files, 3);
    if (result.status !== PublicationStatus.Published) throw new Error(JSON.stringify(result));
    expect(result).toMatchObject({ publication_path: publicationRecordPath(published ? 2 : 1), error: null, publication_error: null });
    expect(result.reader.status().last_verified_boundary?.record_seq ?? 0).toBe(empty ? 0 : 1);
    expect(() => result.reader.recoverySource()).not.toThrow();
    expect(env.files.data.get("journal/manifest.json")).toEqual(root);
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
    expect(env.files.data.get(env.bundle.publication_candidate.path)).toBeUndefined();
    expect(env.files.publications).toEqual([{ source_path: env.bundle.publication_candidate.path, target_path: env.bundle.publication_path,
      expected_source: { byte_length: env.bundle.publication_candidate.byte_length, sha256: env.bundle.publication_candidate.sha256 } }]);
    expect(await publishRecoveryPublication(env.bundle, env.files, 3)).toMatchObject({ status: PublicationStatus.Unchanged, reader: null, error: { code: "candidate_not_ready" } });
    expect(env.files.publications).toHaveLength(1);
  });
  it("拒绝复制、错误会话和重复调用，公开修改不影响私存依据", async () => {
    const env = await commitFixture(), expected = structuredClone(env.bundle);
    expect(await publishRecoveryPublication(structuredClone(env.bundle), env.files, 3)).toMatchObject({ status: "unchanged", error: { code: "candidate_not_ready" } });
    const other = new Files({});
    expect(await publishRecoveryPublication(env.bundle, other, 3)).toMatchObject({ status: "unchanged", error: { code: "candidate_not_ready" } });
    expect(other.calls).toHaveLength(0);
    expect(await publishRecoveryPublication(env.bundle, env.files, 0)).toMatchObject({ status: "unchanged", error: { code: "invalid_candidate_input" } });
    Object.assign(env.bundle, { publication_path: "evil.json", publication_candidate: { path: "evil.json", byte_length: 1, sha256: GENESIS_HASH } });
    env.bundle.publication.generation.active_segment.path = "evil.json"; Object.assign(env.bundle.next_chain, { publication_seq: 99 });
    const first = publishRecoveryPublication(env.bundle, env.files, 3);
    expect(await publishRecoveryPublication(env.bundle, env.files, 3)).toMatchObject({ status: "unchanged", error: { code: "candidate_not_ready" } });
    expect(await first).toMatchObject({ status: "published", publication_path: expected.publication_path });
    expect(env.files.publications).toEqual([{ source_path: expected.publication_candidate.path, target_path: expected.publication_path,
      expected_source: { byte_length: expected.publication_candidate.byte_length, sha256: expected.publication_candidate.sha256 } }]);
  });
  it.each(["source", "baseline", "generation", "candidate", "active", "replacement", "tail"])("发布前拒绝损坏的%s", async kind => {
    const env = await commitFixture();
    const paths: Record<string, string> = { source: sourcePath, baseline: env.publication.generation.baseline.path,
      generation: env.bundle.generation_file.path, candidate: env.bundle.publication_candidate.path,
      active: env.bundle.active_segment_file.path, replacement: prefixPath, tail: tailPath };
    const path = paths[kind]!, old = env.files.data.get(path)!;
    env.files.data.set(path, Buffer.concat([old, Buffer.from("changed")]));
    const result = await publishRecoveryPublication(env.bundle, env.files, 3);
    expect(result).toMatchObject({ status: "unchanged", reader: null, error: { write_outcome: "not_started" } });
    expect(env.files.publications).toHaveLength(0);
    expect(env.files.data.has(env.bundle.publication_path)).toBe(false);
    expect(env.files.data.has(env.bundle.publication_candidate.path)).toBe(true);
  });
  it("发布前拒绝链尾前进", async () => {
    const env = await commitFixture(); await advanceFixture(env, fixtureId(6050));
    expect(await publishRecoveryPublication(env.bundle, env.files, 3)).toMatchObject({ status: "unchanged", error: { code: "hash_mismatch" } });
    expect(env.files.publications).toHaveLength(0);
  });
  it("目标竞争返回明确未发布并保留双方文件", async () => {
    const env = await commitFixture(), competitor = Buffer.from("competitor");
    env.files.onPublish = input => { env.files.data.set(input.target_path, competitor); return env.files.move(input); };
    expect(await publishRecoveryPublication(env.bundle, env.files, 3)).toMatchObject({ status: "unchanged", reader: null,
      error: { phase: "publish", platform_fault: { write_outcome: "not_started" } } });
    expect(env.files.data.get(env.bundle.publication_path)).toEqual(competitor);
    expect(env.files.data.has(env.bundle.publication_candidate.path)).toBe(true);
  });
  it.each([PublicationStatus.Uncertain, PublicationStatus.Published, PublicationStatus.Unchanged, null])("原生调用结果不明时冻结凭据，回执=%s", async status => {
    const env = await commitFixture();
    env.files.onPublish = input => {
      env.files.move(input);
      if (status === null) throw new Error("Lost publication reply.");
      return { status, error: fault(CandidatePhase.Publish) };
    };
    const result = await publishRecoveryPublication(env.bundle, env.files, 3);
    expect(result).toMatchObject({ status: "uncertain", reader: null, error: { write_outcome: "uncertain" } });
    if (status !== null) expect(result.error?.platform_fault).toEqual(fault(CandidatePhase.Publish));
    const original = structuredClone(result);
    if (result.error) Object.assign(result.error, { code: "mutated" });
    const repeated = await publishRecoveryPublication(env.bundle, env.files, 0);
    expect(repeated).toEqual(original);
    if (repeated.error) Object.assign(repeated.error, { code: "mutated_again" });
    expect(await publishRecoveryPublication(env.bundle, env.files, NaN)).toEqual(original);
    expect(env.files.publications).toHaveLength(1);
    expect(env.files.data.has(env.bundle.publication_path)).toBe(true);
    expect(env.files.data.get(sourcePath)).toEqual(env.original);
  });
  it.each(["metadata", "business", "close"])("发布后%s故障保持不确定并保存诊断", async kind => {
    const env = await commitFixture();
    env.files.onPublish = input => {
      const result = env.files.move(input);
      if (kind === "close") env.files.faults.set(`${CandidatePhase.Close}:${env.bundle.generation_file.path}`, fault(CandidatePhase.Close));
      else env.files.data.set(kind === "metadata" ? input.target_path : prefixPath, Buffer.from("corrupt"));
      return result;
    };
    const result = await publishRecoveryPublication(env.bundle, env.files, 3);
    expect(result).toMatchObject({ status: "uncertain", reader: null, error: { write_outcome: "uncertain" }, publication_error: { code: expect.any(String) } });
    if (kind === "close") expect(result).toMatchObject({ error: { close_fault: fault(CandidatePhase.Close) },
      publication_error: { detail: { close_fault: fault(CandidatePhase.Close) } } });
    expect(await publishRecoveryPublication(env.bundle, env.files, 3)).toEqual(result);
    expect(env.files.publications).toHaveLength(1);
  });
  it("发布后业务合法但边界前进时拒绝交接", async () => {
    const env = await commitFixture(), instance = fixtureId(1002);
    const encoded = createSimulationJournalCodec().encode({ event_type: JournalEventType.ProtocolRegistered, correlation: {}, payload: {
      fact_key: "late-registration", operation_id: fixtureId(7100), originating_service_instance_id: instance,
      originating_communication_generation: instance, observed_communication_generation: instance, pico_request_id: 2,
      observed_at: "2026-01-01T00:00:00Z", evidence_id: fixtureId(7101) } }, {
      segment_id: env.bundle.publication.generation.active_segment.segment_id, record_seq: 2, event_id: fixtureId(7102),
      service_instance_id: instance, prev_record_hash: env.prepared.evidence.last_record_hash, recorded_at: "2026-01-01T00:00:00Z" });
    env.files.onPublish = input => {
      const result = env.files.move(input);
      env.files.data.set(env.bundle.active_segment_file.path, Buffer.from(encoded.bytes));
      return result;
    };
    const result = await publishRecoveryPublication(env.bundle, env.files, 3);
    expect(result).toMatchObject({ status: "uncertain", reader: null,
      error: { phase: "post_publish_verify", code: "hash_mismatch" }, publication_error: null });
    const verified = await new PublishedJournalReader(env.files, 3).read();
    expect(verified).toMatchObject({ status: "verified_prefix", last_verified_boundary: { record_seq: 2 } });
    expect(await publishRecoveryPublication(env.bundle, env.files, 3)).toEqual(result);
    expect(env.files.publications).toHaveLength(1);
  });
  it("发布前读取和关闭故障同时保留", async () => {
    const env = await commitFixture(), path = env.publication.generation.baseline.path;
    env.files.faults.set(`${CandidatePhase.Read}:${path}`, fault(CandidatePhase.Read));
    env.files.faults.set(`${CandidatePhase.Close}:${path}`, fault(CandidatePhase.Close));
    expect(await publishRecoveryPublication(env.bundle, env.files, 3)).toMatchObject({ status: "unchanged", reader: null,
      error: { platform_fault: fault(CandidatePhase.Read), close_fault: fault(CandidatePhase.Close) },
      publication_error: { path, detail: { platform_fault: fault(CandidatePhase.Read), close_fault: fault(CandidatePhase.Close) } } });
    expect(env.files.publications).toHaveLength(0);
  });
});

describe("隔离后发布候选准备", () => {
  it.each([false, true])("准备新代次与空活动段，空前缀=%s", async empty => {
    const env = await preparedFixture(empty), manifest = Buffer.from(env.files.data.get("journal/manifest.json")!);
    const result = await prepareTailPublication(env.prepared, env.files, publicationTargets);
    if (result.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(result));
    expect(result.publication.generation).toMatchObject({ generation_id: publicationTargets.generation_id,
      previous_generation_id: env.publication.generation.generation_id,
      active_segment: { segment_id: publicationTargets.active_segment_id, first_record_seq: empty ? 1 : 2 } });
    expect(result.publication.generation.closed_segments).toHaveLength(empty ? 0 : 1);
    expect(result.publication.generation.source_evidence).toHaveLength(1);
    expect(env.files.data.get(result.active_segment_file.path)).toEqual(Buffer.alloc(0));
    expect(fileHash(env.files.data.get(result.generation_file.path)!)).toBe(result.publication.manifest.generation_hash);
    expect(env.files.data.get("journal/manifest.json")).toEqual(manifest);
    expect(env.files.handles.size).toBe(0);
    env.files.data.set(result.publication_path, env.files.data.get(result.publication_candidate.path)!);
    const replay = new PublishedJournalReader(env.files, 3);
    expect((await replay.read()).status).toBe("verified_prefix");
    expect(replay.status().last_verified_boundary?.record_seq ?? 0).toBe(empty ? 0 : 1);
  });
  it("从后续代次准备下一记录，公开谱系和预算修改不影响凭据", async () => {
    const env = await preparedFixture(false, true), root = Buffer.from(env.files.data.get("journal/manifest.json")!);
    const expectedHash = env.prepared.provenance.tip.publication_hash;
    Object.assign(env.prepared.provenance.tip, { publication_seq: 888, publication_hash: "f".repeat(64) });
    Object.assign(env.prepared.provenance, { generation_ids: [], generation_paths: [], publication_bytes: PUBLICATION_CHAIN_LIMITS.max_bytes,
      generation_bytes: PUBLICATION_CHAIN_READ_LIMITS.max_generation_bytes });
    const result = await prepareTailPublication(env.prepared, env.files, publicationTargets);
    if (result.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(result));
    expect(result.source_chain).toMatchObject({ publication_seq: 1, publication_hash: expectedHash });
    expect(result.next_chain.publication_seq).toBe(2); expect(result.publication_path).toBe(publicationRecordPath(2));
    expect(readPublicationRecord(env.files.data.get(result.publication_candidate.path)!)).toMatchObject({ publication_seq: 2,
      previous_publication_hash: expectedHash, previous_generation_id: fixtureId(6010), manifest: result.publication.manifest });
    expect(env.files.data.has(result.publication_path)).toBe(false); expect(env.files.data.get("journal/manifest.json")).toEqual(root);
  });
  it("拒绝历史代次复用、历史路径及正式记录槽，且不消耗来源", async () => {
    const env = await preparedFixture(false, true), calls = env.files.calls.length;
    for (const invalid of [{ generation_id: env.publication.generation.generation_id.toUpperCase() },
      { generation_path: env.publication.manifest.generation_path.toUpperCase() }, { active_segment_path: publicationRecordPath(2) },
      { publication_candidate_path: publicationRecordPath(2) },
      { publication_candidate_path: publicationTargets.publication_candidate_path.replace("journal/publications", "JOURNAL/PUBLICATIONS") }]) {
      expect(await prepareTailPublication(env.prepared, env.files, { ...publicationTargets, ...invalid })).toMatchObject({ status: "failed", candidates: [] });
    }
    expect(env.files.calls).toHaveLength(calls);
    expect((await prepareTailPublication(env.prepared, env.files, publicationTargets)).status).toBe(CandidatePreparationStatus.Prepared);
  });
  it("隔离目标拒绝发布命名空间，失败后仍可认领", async () => {
    const env = fixture(); await env.reader.read();
    expect(await prepareTailQuarantine(env.reader, env.files, { ...targets, tail_path: publicationRecordPath(1) }))
      .toMatchObject({ status: "failed", error: { code: "invalid_publication_target" }, candidates: [] });
    expect((await prepareTailQuarantine(env.reader, env.files, targets)).status).toBe(CandidatePreparationStatus.Prepared);
  });
  it("链尾前进后停止准备，复核失败不消耗凭据", async () => {
    const env = await preparedFixture(false, true), changed = await advanceFixture(env, fixtureId(6020));
    expect(await prepareTailPublication(env.prepared, env.files, publicationTargets))
      .toMatchObject({ status: "failed", error: { code: "hash_mismatch", write_outcome: "not_started" }, candidates: [] });
    env.files.data.delete(changed.publication_path); env.files.data.delete(changed.manifest.generation_path);
    expect((await prepareTailPublication(env.prepared, env.files, publicationTargets)).status).toBe(CandidatePreparationStatus.Prepared);
  });
  it("纯组合核对数量及两类累计预算，修改副本不能扩充真实来源", async () => {
    const env = await preparedFixture(), calls = env.files.calls.length;
    for (const changed of [{ publication_bytes: PUBLICATION_CHAIN_LIMITS.max_bytes },
      { generation_bytes: PUBLICATION_CHAIN_READ_LIMITS.max_generation_bytes },
      { tip: { ...env.prepared.provenance.tip, publication_seq: PUBLICATION_CHAIN_LIMITS.max_records } }]) {
      const copy = structuredClone(env.prepared); Object.assign(copy.provenance, changed);
      expect(() => createTailPublicationPlan(copy, publicationTargets)).toThrowError(expect.objectContaining({ code: PublicationReadCode.PublicationLimit }));
    }
    expect(env.files.calls).toHaveLength(calls);
    expect((await prepareTailPublication(env.prepared, env.files, publicationTargets)).status).toBe(CandidatePreparationStatus.Prepared);
  });
  it("公开准备结果修改不影响凭据，成功后不能再次认领", async () => {
    const env = await preparedFixture();
    env.prepared.publication.generation.active_segment.path = "injected";
    Object.assign(env.prepared.evidence, { source_sha256: "f".repeat(64) });
    expect(await prepareTailPublication(env.prepared, env.files, publicationTargets)).toMatchObject({ status: "prepared",
      source_publication: { generation: { active_segment: { path: sourcePath } } } });
    const calls = env.files.calls.length;
    expect(await prepareTailPublication(env.prepared, env.files, publicationTargets)).toMatchObject({ status: "failed", error: { code: "candidate_not_ready" }, candidates: [] });
    expect(env.files.calls).toHaveLength(calls);
  });
  it("复制的结果或其他文件会话不能伪造准备凭据", async () => {
    const env = await preparedFixture();
    expect((await prepareTailPublication(structuredClone(env.prepared), env.files, publicationTargets)).status).toBe("failed");
    expect((await prepareTailPublication(env.prepared, new Files({}), publicationTargets)).status).toBe("failed");
    expect((await prepareTailPublication(env.prepared, env.files, publicationTargets)).status).toBe("prepared");
  });
  it.each([{ generation_path: prefixPath }, { active_segment_id: fixtureId(1001) }])("目标冲突时不消耗凭据 %j", async invalid => {
    const env = await preparedFixture();
    expect((await prepareTailPublication(env.prepared, env.files, { ...publicationTargets, ...invalid })).status).toBe("failed");
    expect((await prepareTailPublication(env.prepared, env.files, publicationTargets)).status).toBe("prepared");
  });
  it("当前入口变化时停止准备，预核对失败不消耗凭据", async () => {
    const env = await preparedFixture(), manifest = Buffer.from(env.files.data.get("journal/manifest.json")!);
    env.files.data.set("journal/manifest.json", Buffer.from("changed\n"));
    expect(await prepareTailPublication(env.prepared, env.files, publicationTargets)).toMatchObject({ status: "failed",
      path: "journal/manifest.json", error: { code: "invalid_json", write_outcome: "not_started" },
      publication_error: { code: "invalid_json", path: "journal/manifest.json" }, candidates: [] });
    env.files.data.set("journal/manifest.json", manifest);
    expect((await prepareTailPublication(env.prepared, env.files, publicationTargets)).status).toBe("prepared");
  });
  it("整链复核同时读取和关闭失败时保留两项原始故障", async () => {
    const env = await preparedFixture(), path = "journal/manifest.json", readFault = fault(CandidatePhase.Read), closeFault = fault(CandidatePhase.Close);
    env.files.faults.set(`${CandidatePhase.Read}:${path}`, readFault); env.files.faults.set(`${CandidatePhase.Close}:${path}`, closeFault);
    expect(await prepareTailPublication(env.prepared, env.files, publicationTargets)).toMatchObject({ status: "failed", path,
      error: { code: PublicationReadCode.FileFailed, platform_fault: readFault, close_fault: closeFault, write_outcome: "not_started" },
      read_error: { platform_fault: readFault, close_fault: closeFault },
      publication_error: { code: PublicationReadCode.FileFailed, detail: { platform_fault: readFault, close_fault: closeFault } }, candidates: [] });
  });
  it("准备后尾证据损坏时拒绝生成新代次", async () => {
    const env = await preparedFixture(); env.files.data.get(tailPath)![0] = 33;
    expect(await prepareTailPublication(env.prepared, env.files, publicationTargets)).toMatchObject({ status: "failed", path: tailPath,
      error: { code: "hash_mismatch", write_outcome: "not_started" }, candidates: [] });
    env.files.data.set(tailPath, Buffer.from(env.tail));
    expect((await prepareTailPublication(env.prepared, env.files, publicationTargets)).status).toBe("prepared");
  });
  it.each([CandidatePhase.Create, CandidatePhase.Sync])("代次文件%s失败时保留已创建候选和原入口", async phase => {
    const env = await preparedFixture(), manifest = Buffer.from(env.files.data.get("journal/manifest.json")!);
    env.files.faults.set(`${phase}:${publicationTargets.generation_path}`, fault(phase));
    const failed = await prepareTailPublication(env.prepared, env.files, publicationTargets);
    if (failed.status !== CandidatePreparationStatus.Failed) throw new Error("Expected failed publication preparation.");
    expect(failed.error).toMatchObject({ phase, write_outcome: "uncertain" });
    expect(failed.candidates[0]).toEqual({ path: publicationTargets.active_segment_path, state: "created" });
    expect(env.files.data.get("journal/manifest.json")).toEqual(manifest);
    expect(env.files.data.has(publicationTargets.active_segment_path)).toBe(true);
    expect(env.files.handles.size).toBe(0);
    expect((await prepareTailPublication(env.prepared, env.files, publicationTargets)).status).toBe("failed");
  });
});
