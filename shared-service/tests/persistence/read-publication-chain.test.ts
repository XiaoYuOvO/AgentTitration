import { describe, expect, it } from "vitest";
import { FileStatus } from "../../src/ports/platform.js";
import type { FileHandle, FileResult, PlatformFault } from "../../src/ports/platform.js";
import { FileSessionErrorCode } from "../../src/infrastructure/platform/file-session-protocol.js";
import type { JournalReadPort } from "../../src/infrastructure/persistence/journal-segment-types.js";
import { PublicationReadCode, PublicationReadPhase, PublicationReadStatus, PUBLICATION_MANIFEST_PATH } from "../../src/infrastructure/persistence/publication-types.js";
import type { PublicationGeneration, PublicationManifest } from "../../src/infrastructure/persistence/publication-types.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { PUBLICATION_CHAIN_READ_LIMITS, readPublicationChain } from "../../src/infrastructure/persistence/read-publication-chain.js";
import { PublicationChainCursor } from "../../src/infrastructure/persistence/publication-chain.js";
import { encodePublicationRecord, publicationRecordPath, readPublicationRecord } from "../../src/infrastructure/persistence/publication-record.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createJournalPublication, fileHash, jsonLine, missingPublicationFileFault } from "../fixtures/journal-publication.js";

class Files implements JournalReadPort {
  readonly handles = new Map<FileHandle, string>();
  readonly opened: string[] = [];
  readonly closed: string[] = [];
  readonly readBytes = new Map<string, number>();
  faultPath = publicationRecordPath(3);
  openFault: PlatformFault | null = null;
  closeFault: PlatformFault | null = null;
  constructor(readonly data: Record<string, Uint8Array>) {}
  async open(path: string): Promise<FileResult<FileHandle>> {
    this.opened.push(path);
    if (path === this.faultPath && this.openFault) return { status: FileStatus.Fault, error: this.openFault };
    if (!this.data[path]) return { status: FileStatus.Fault, error: missingPublicationFileFault() };
    const handle = { id: Symbol(path) }; this.handles.set(handle, path);
    return { status: FileStatus.Ok, value: handle };
  }
  async read(handle: FileHandle, input: { offset: number; max_bytes: number }): Promise<FileResult<{ bytes: Uint8Array; eof: boolean }>> {
    const path = this.handles.get(handle)!, data = this.data[path]!, bytes = data.subarray(input.offset, input.offset + Math.min(input.max_bytes, 37));
    this.readBytes.set(path, (this.readBytes.get(path) ?? 0) + bytes.length);
    return { status: FileStatus.Ok, value: { bytes, eof: input.offset + bytes.length >= data.length } };
  }
  async close(handle: FileHandle): Promise<FileResult<void>> {
    const path = this.handles.get(handle)!; this.closed.push(path);
    if (path === this.faultPath && this.closeFault) return { status: FileStatus.Fault, error: this.closeFault };
    this.handles.delete(handle); return { status: FileStatus.Ok, value: undefined };
  }
}
function fixture() {
  const root = createJournalPublication(fixtureId(1300), "journal/old.jsonl"), rootBytes = jsonLine(root.manifest);
  const data: Record<string, Uint8Array> = { [PUBLICATION_MANIFEST_PATH]: rootBytes, [root.manifest.generation_path]: jsonLine(root.generation) };
  const cursor = new PublicationChainCursor(rootBytes), manifests: PublicationManifest[] = [root.manifest], generations: PublicationGeneration[] = [root.generation];
  for (let sequence = 1; sequence <= 2; sequence += 1) {
    const tip = cursor.snapshot(), generation = structuredClone(root.generation);
    generation.generation_id = fixtureId(1300 + sequence); generation.previous_generation_id = tip.manifest.generation_id;
    generation.baseline.path = `journal/baselines/base-${sequence}.jsonl`;
    generation.active_segment = { segment_id: fixtureId(1310 + sequence), path: `journal/active-${sequence}.jsonl`, first_record_seq: 1, prev_record_hash: GENESIS_HASH };
    const bytes = jsonLine(generation), manifest: PublicationManifest = { schema_version: 1, generation_id: generation.generation_id,
      generation_path: `journal/generations/generation-${sequence}.json`, generation_hash: fileHash(bytes) };
    const record = encodePublicationRecord({ schema_version: 1, publication_seq: sequence, previous_publication_hash: tip.publication_hash,
      previous_generation_id: tip.manifest.generation_id, manifest }).bytes;
    data[manifest.generation_path] = bytes; data[publicationRecordPath(sequence)] = record; cursor.consume(record);
    manifests.push(manifest); generations.push(generation);
  }
  data[generations[2]!.baseline.path] = root.files[root.generation.baseline.path]!;
  data[generations[2]!.active_segment.path] = new Uint8Array();
  function refreshLast(): void {
    const manifest = manifests[2]!, bytes = jsonLine(generations[2]!); manifest.generation_hash = fileHash(bytes);
    data[manifest.generation_path] = bytes;
    const { publication_hash: _hash, ...body } = readPublicationRecord(Buffer.from(data[publicationRecordPath(2)]!));
    data[publicationRecordPath(2)] = encodePublicationRecord({ ...body, manifest }).bytes;
  }
  return { data, manifests, generations, rootBytes, refreshLast };
}
describe("顺序文件链解析与日志装配", () => {
  it("验证两代历史元数据，只从链尾读取业务文件", async () => {
    const env = fixture(), files = new Files(env.data), reader = new PublishedJournalReader(files, 3);
    const loaded = await reader.read();
    expect(loaded.status).toBe(PublicationReadStatus.VerifiedPrefix);
    expect(loaded.publication?.manifest).toEqual(env.manifests[2]);
    expect(files.opened).toEqual([PUBLICATION_MANIFEST_PATH, env.manifests[0]!.generation_path, publicationRecordPath(1), env.manifests[1]!.generation_path,
      publicationRecordPath(2), env.manifests[2]!.generation_path, publicationRecordPath(3), env.generations[2]!.baseline.path, env.generations[2]!.active_segment.path]);
    expect(files.handles.size).toBe(0); expect(env.data[PUBLICATION_MANIFEST_PATH]).toEqual(env.rootBytes);
    expect(() => reader.recoverySource()).not.toThrow();
  });
  it("下一项缺失结束连续链，忽略更大序号文件", async () => {
    const env = fixture(); env.data[publicationRecordPath(3)] = env.data[publicationRecordPath(2)]!; delete env.data[publicationRecordPath(2)];
    const files = new Files(env.data), loaded = await readPublicationChain(files);
    expect(loaded).toMatchObject({ ok: true, chain: { publication_seq: 1 }, publication: { manifest: env.manifests[1] }, provenance: {
      tip: { publication_seq: 1 }, generation_ids: env.manifests.slice(0, 2).map(manifest => manifest.generation_id.toLowerCase()),
      generation_paths: env.manifests.slice(0, 2).map(manifest => manifest.generation_path.toLowerCase()),
      publication_bytes: env.rootBytes.length + env.data[publicationRecordPath(1)]!.length,
      generation_bytes: env.manifests.slice(0, 2).reduce((total, manifest) => total + env.data[manifest.generation_path]!.length, 0) } });
    expect(files.opened).not.toContain(publicationRecordPath(3)); expect(files.handles.size).toBe(0);
  });
  it("同一不存在状态码的后端失效及关闭失败均保留诊断", async () => {
    for (const close of [false, true]) {
      const env = fixture(), files = new Files(env.data), fault = { ...missingPublicationFileFault(), code: FileSessionErrorCode.BackendInvalidated };
      if (close) { env.data[files.faultPath] = new Uint8Array(); files.closeFault = fault; } else files.openFault = fault;
      const loaded = await readPublicationChain(files);
      expect(loaded).toMatchObject({ ok: false, chain: { publication_seq: 2 }, error: { phase: PublicationReadPhase.PublicationChain,
        path: files.faultPath, code: PublicationReadCode.FileFailed, detail: close ? { close_fault: fault } : { platform_fault: fault } } });
      expect(files.opened).not.toContain(env.generations[2]!.baseline.path);
    }
  });
  it("坏记录、代次 JSON、前代与保留路径错误均拒绝且保留前缀", async () => {
    const cases = [
      { change(env: ReturnType<typeof fixture>) { env.data[publicationRecordPath(2)] = Buffer.from("broken\n"); }, code: PublicationReadCode.InvalidJson },
      { change(env: ReturnType<typeof fixture>) { env.data[env.manifests[2]!.generation_path] = Buffer.from("changed\n"); }, code: PublicationReadCode.InvalidJson },
      { change(env: ReturnType<typeof fixture>) { env.generations[2]!.previous_generation_id = fixtureId(1399); env.refreshLast(); }, code: PublicationReadCode.GenerationMismatch },
      { change(env: ReturnType<typeof fixture>) { env.generations[2]!.baseline.path = "JOURNAL\\PUBLICATIONS\\data.bin"; env.refreshLast(); }, code: PublicationReadCode.InvalidReferences },
    ];
    for (const invalid of cases) {
      const env = fixture(); invalid.change(env); const files = new Files(env.data), reader = new PublishedJournalReader(files, 3);
      expect(await reader.read()).toMatchObject({ status: PublicationReadStatus.Rejected, publication: { manifest: env.manifests[1] },
        error: { code: invalid.code }, last_verified_boundary: null });
      expect(files.opened).not.toContain(env.generations[2]!.baseline.path); expect(files.handles.size).toBe(0);
      expect(() => reader.recoverySource()).toThrow();
    }
  });
  it("数量预算仅探测存在，关闭后报上限且不读取超限项", async () => {
    const env = fixture(), files = new Files(env.data), loaded = await readPublicationChain(files, { ...PUBLICATION_CHAIN_READ_LIMITS, max_records: 1 });
    expect(loaded).toMatchObject({ ok: false, chain: { publication_seq: 1 }, error: { code: PublicationReadCode.PublicationLimit, path: publicationRecordPath(2) } });
    expect(files.readBytes.has(publicationRecordPath(2))).toBe(false); expect(files.closed).toContain(publicationRecordPath(2)); expect(files.handles.size).toBe(0);
  });
  it("发布与代次累计预算最多多读一字节并保留最后前缀", async () => {
    const env = fixture(), generationPath = env.manifests[1]!.generation_path;
    const generationBudget = env.data[env.manifests[0]!.generation_path]!.length + env.data[generationPath]!.length - 1;
    const generations = new Files(env.data), result = await readPublicationChain(generations, { ...PUBLICATION_CHAIN_READ_LIMITS, max_generation_bytes: generationBudget });
    expect(result).toMatchObject({ ok: false, chain: { publication_seq: 0 }, error: { code: PublicationReadCode.PublicationLimit, phase: PublicationReadPhase.Generation } });
    expect(generations.readBytes.get(generationPath)).toBe(env.data[generationPath]!.length); expect(generations.handles.size).toBe(0);
    const records = new Files(env.data), max_bytes = env.rootBytes.length + env.data[publicationRecordPath(1)]!.length + env.data[publicationRecordPath(2)]!.length - 1;
    expect(await readPublicationChain(records, { ...PUBLICATION_CHAIN_READ_LIMITS, max_bytes })).toMatchObject({ ok: false,
      chain: { publication_seq: 1 }, error: { code: PublicationReadCode.PublicationLimit, phase: PublicationReadPhase.PublicationChain } });
    expect(records.handles.size).toBe(0);
  });
});
