import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EntityKind } from "../../../contracts/src/common.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { SimulationOperation } from "../../../contracts/src/simulation-commit.js";
import { FileOpenMode, FileStatus, PublicationStatus, RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../src/ports/platform.js";
import { prepareCompletePublication, publishRecoveryPublication } from "../../src/infrastructure/persistence/tail-publication.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { recoveryCommitFixture } from "../fixtures/recovery-commit.js";
import type { FileResult, PlatformFault, RuntimeLease } from "../../src/ports/platform.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import type { RuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import { AtomicFilePublisher, CandidatePreparationStatus } from "../../src/infrastructure/persistence/candidate-file.js";
import { InitializationStatus, initializeSimulationPublication } from "../../src/infrastructure/persistence/initial-publication.js";
import type { InitialPublicationFiles } from "../../src/infrastructure/persistence/initial-publication.js";
import { PUBLICATION_MANIFEST_PATH, PublicationReadStatus } from "../../src/infrastructure/persistence/publication-types.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { fileHash, jsonLine } from "../fixtures/journal-publication.js";
import { encodePublicationRecord, publicationRecordPath } from "../../src/infrastructure/persistence/publication-record.js";

const worker_entry = new URL("../../../dist/shared-service/src/infrastructure/platform/file-session-worker.js", import.meta.url);
function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(JSON.stringify(result.error));
  return result.value;
}
function initialization() {
  const base = createActionContext();
  return { base, draft: { event_type: JournalEventType.SimulationInitialized as const, commit_id: randomUUID(),
    correlation: { operation_id: randomUUID() }, input_event_ids: [], settlement_keys: [],
    payload: { operation: SimulationOperation.Initialize as const, mock: true as const, initialization_evidence_id: fixtureId(205), snapshot: base.task.value.snapshot },
    changes: [{ entity_kind: EntityKind.Device as const, entity_id: base.device.entity_id, expected_version: 0 as const, replacement: base.device },
      ...base.inventories.map(entry => ({ entity_kind: EntityKind.Inventory as const, entity_id: entry.entity_id, expected_version: 0 as const, replacement: entry }))] } };
}
const injected: PlatformFault = { operation: "test", phase: "test", code: "INJECTED_FAILURE", platform_code: null,
  message: "Injected failure.", write_outcome: WriteOutcome.Uncertain };

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("真实首次模拟日志初始化", () => {
  let root: string, ownership: WindowsRuntimeOwnership, lease: RuntimeLease, session: RuntimeWritableFileSession;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "at-initial-journal-"));
    await mkdir(join(root, "journal", "baselines"), { recursive: true });
    await mkdir(join(root, "journal", "generations"));
    await mkdir(join(root, "journal", "publications"));
    ownership = new WindowsRuntimeOwnership();
    const acquired = await ownership.acquire(root);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    lease = acquired.lease;
    session = value(await startRuntimeWritableFileSession({ ownership, lease, worker_entry }));
  });
  afterEach(async () => {
    expect((await session.shutdown()).status).toBe(FileStatus.Ok);
    expect((await ownership.release(lease)).status).toBe(RuntimeReleaseStatus.Released);
    const target = resolve(root);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("at-initial-journal-")) throw new Error("测试目录超出预期范围。");
    await rm(target, { recursive: true, force: true });
  }, 30000);
  function files(overrides: Partial<InitialPublicationFiles>): InitialPublicationFiles {
    return { createExclusive: path => session.createExclusive(path), openExisting: (path, mode) => session.openExisting(path, mode),
      open: path => session.open(path), read: (handle, input) => session.read(handle, input),
      appendFull: (handle, input) => session.appendFull(handle, input), sync: handle => session.sync(handle),
      close: handle => session.close(handle), publishCreateOnly: input => session.publishCreateOnly(input), ...overrides };
  }
  async function read(path: string): Promise<Buffer> {
    const handle = value(await session.open(path));
    try { return Buffer.from(value(await session.read(handle, { offset: 0, max_bytes: 1048576 })).bytes); }
    finally { value(await session.close(handle)); }
  }
  it("完整日志换代后在新段提交恢复并再次重建", async () => {
    const { base, draft } = initialization(), initialized = await initializeSimulationPublication(session, randomUUID(), draft);
    if (initialized.status !== InitializationStatus.Initialized) throw new Error(JSON.stringify(initialized));
    const original = await read("journal/initial.jsonl"), manifest = await read(PUBLICATION_MANIFEST_PATH);
    const source = new PublishedJournalReader(session, 2);
    expect((await source.read()).status).toBe(PublicationReadStatus.VerifiedPrefix);
    const prepared = await prepareCompletePublication(source, session, { generation_id: randomUUID(), generation_path: "journal/generations/complete.json",
      active_segment_id: randomUUID(), active_segment_path: "journal/recovered.jsonl", publication_candidate_path: `journal/publications/.candidate-${randomUUID()}.json` });
    if (prepared.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(prepared));
    const result = await publishRecoveryPublication(prepared, session, 2);
    if (result.status !== PublicationStatus.Published) throw new Error(JSON.stringify(result));
    const previous = result.reader.status().last_verified_boundary!, handle = value(await session.openExisting("journal/recovered.jsonl", FileOpenMode.Append));
    try {
      const writer = new AuthoritativeJournalStore({ files: session, handle, codec: createSimulationJournalCodec(), service_instance_id: randomUUID(),
        segment_id: prepared.publication.generation.active_segment.segment_id, initial_offset: 0, last_durable_boundary: previous,
        storage_epoch: 2, enable_simulation_commits: true, recovery_source: result.reader.recoverySource() });
      expect(writer.status()).toMatchObject({ recovery_pending: true, pending_tail_isolations: 0 });
      const { candidate, draft: recovery } = recoveryCommitFixture({ recovery_event_id: randomUUID(), now_ms: Date.now(),
        device: result.reader.readDevice(base.device.entity_id)!, tasks: [], inventories: base.inventories }, previous, randomUUID(), randomUUID());
      expect(await writer.commit(recovery)).toMatchObject({ status: "durable", receipt: { event_id: candidate.recovery_event_id, record_seq: previous.record_seq + 1 } });
      expect(writer.status().recovery_pending).toBe(false);
      const replay = new PublishedJournalReader(session, 3);
      expect((await replay.read()).status).toBe(PublicationReadStatus.VerifiedPrefix);
      expect(replay.readDevice(base.device.entity_id)).toEqual(writer.readDevice(base.device.entity_id));
      expect(replay.status().last_verified_boundary?.record_seq).toBe(previous.record_seq + 1);
      expect(await read("journal/initial.jsonl")).toEqual(original);
      expect(await read(PUBLICATION_MANIFEST_PATH)).toEqual(manifest);
    } finally { expect((await session.close(handle)).status).toBe(FileStatus.Ok); }
  }, 30000);
  it("首次初始化重建设备与库存，复制输入且重复调用保留已发布文件", async () => {
    const { base, draft } = initialization(), originalEvidence = draft.payload.initialization_evidence_id;
    const running = initializeSimulationPublication(session, randomUUID(), draft);
    draft.payload.initialization_evidence_id = randomUUID();
    const initialized = await running;
    if (initialized.status !== InitializationStatus.Initialized) throw new Error(JSON.stringify(initialized));
    expect(initialized.receipt.record_seq).toBe(1);
    const reader = new PublishedJournalReader(session, 2), loaded = await reader.read();
    expect(loaded.status).toBe(PublicationReadStatus.VerifiedPrefix);
    expect(reader.readDevice(base.device.entity_id)).toEqual(base.device);
    for (const inventory of base.inventories) expect(reader.readInventory(inventory.entity_id)).toEqual(inventory);
    expect(reader.readTask(base.task.entity_id)).toBeNull();
    const paths = [PUBLICATION_MANIFEST_PATH, initialized.publication.manifest.generation_path,
      initialized.publication.generation.baseline.path, initialized.publication.generation.active_segment.path];
    const before = await Promise.all(paths.map(read));
    expect(before[3]!.toString()).toContain(originalEvidence);
    expect(before[3]!.toString()).not.toContain(draft.payload.initialization_evidence_id);
    expect(await initializeSimulationPublication(session, randomUUID(), initialization().draft)).toMatchObject({
      status: InitializationStatus.Failed, phase: "commit", write_outcome: WriteOutcome.NotStarted,
      candidates: [{ path: "journal/initial.jsonl", state: "not_created" }] });
    expect(await Promise.all(paths.map(read))).toEqual(before);
  }, 30000);
  it("真实 Worker 读取连续发布记录并从链尾重建设备和库存", async () => {
    const { base, draft } = initialization(), initialized = await initializeSimulationPublication(session, randomUUID(), draft);
    if (initialized.status !== InitializationStatus.Initialized) throw new Error(JSON.stringify(initialized));
    const rootBytes = await read(PUBLICATION_MANIFEST_PATH), initial = initialized.publication.generation;
    const original = await read(initial.active_segment.path), generation = structuredClone(initial), generation_id = randomUUID();
    generation.generation_id = generation_id; generation.previous_generation_id = initial.generation_id;
    generation.closed_segments = [{ ...initial.active_segment, byte_length: original.length, sha256: fileHash(original),
      last_record_seq: initialized.receipt.record_seq, last_record_hash: initialized.receipt.record_hash }];
    generation.active_segment = { segment_id: randomUUID(), path: `journal/active-${generation_id}.jsonl`,
      first_record_seq: initialized.receipt.record_seq + 1, prev_record_hash: initialized.receipt.record_hash };
    const bytes = jsonLine(generation), manifest = { schema_version: 1 as const, generation_id,
      generation_path: `journal/generations/${generation_id}.json`, generation_hash: fileHash(bytes) };
    const record = encodePublicationRecord({ schema_version: 1, publication_seq: 1, previous_publication_hash: fileHash(rootBytes),
      previous_generation_id: initial.generation_id, manifest }).bytes;
    const preparations = new AtomicFilePublisher(session);
    for (const [path, content] of [[generation.active_segment.path, new Uint8Array()], [manifest.generation_path, bytes],
      [publicationRecordPath(1), record]] as const) {
      const prepared = await preparations.prepare(path, content);
      if (prepared.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(prepared));
    }
    const reader = new PublishedJournalReader(session, 2), loaded = await reader.read();
    expect(loaded).toMatchObject({ status: PublicationReadStatus.VerifiedPrefix, publication: { manifest }, last_verified_boundary: { record_seq: 1 } });
    expect(reader.readDevice(base.device.entity_id)).toEqual(base.device);
    for (const inventory of base.inventories) expect(reader.readInventory(inventory.entity_id)).toEqual(inventory);
    expect(await read(PUBLICATION_MANIFEST_PATH)).toEqual(rootBytes); expect(await read(initial.active_segment.path)).toEqual(original);
  }, 30000);
  it("结构或业务引用无效时不调用文件端口", async () => {
    const { draft } = initialization();
    let calls = 0;
    const forbidden = files({ createExclusive: async () => { calls++; throw new Error("Unexpected create."); } });
    expect(await initializeSimulationPublication(forbidden, randomUUID(), { ...draft, extra: true })).toMatchObject({
      status: InitializationStatus.Failed, phase: "validate", write_outcome: WriteOutcome.NotStarted, candidates: [] });
    draft.changes[0]!.entity_id = randomUUID();
    expect(await initializeSimulationPublication(forbidden, randomUUID(), draft)).toMatchObject({
      status: InitializationStatus.Failed, phase: "validate", write_outcome: WriteOutcome.NotStarted, candidates: [] });
    const damaged = initialization().draft;
    damaged.payload.snapshot = { ...damaged.payload.snapshot, content_hash: "0".repeat(64) };
    expect(await initializeSimulationPublication(forbidden, randomUUID(), damaged)).toMatchObject({
      status: InitializationStatus.Failed, phase: "validate", write_outcome: WriteOutcome.NotStarted, candidates: [] });
    expect(calls).toBe(0);
  });
  it("首次提交同步失败时关闭句柄并保留日志，不生成发布入口", async () => {
    let closed = 0;
    const failed = await initializeSimulationPublication(files({ sync: async () => ({ status: FileStatus.Fault, error: injected }),
      close: async handle => { closed++; return session.close(handle); } }), randomUUID(), initialization().draft);
    expect(closed).toBe(1);
    expect(failed).toMatchObject({ status: InitializationStatus.Failed, phase: "commit", write_outcome: WriteOutcome.Uncertain,
      detail: { commit_result: { status: "storage_fault", code: injected.code }, platform_fault: injected }, close_fault: null,
      candidates: [{ path: "journal/initial.jsonl", state: "created" }] });
    expect((await read("journal/initial.jsonl")).length).toBeGreaterThan(0);
    expect((await session.open(PUBLICATION_MANIFEST_PATH)).status).toBe(FileStatus.Fault);
    expect((await session.open("journal/baselines/initial.jsonl")).status).toBe(FileStatus.Fault);
  });
  it("追加与关闭同时失败时分别保留两项原始故障", async () => {
    const closeFault = { ...injected, code: "INJECTED_CLOSE_FAILURE", operation: "close", platform_code: 998, message: "Close failed." };
    let closed = 0;
    const failed = await initializeSimulationPublication(files({ appendFull: async () => ({ status: FileStatus.Fault, error: injected }),
      close: async handle => { closed++; value(await session.close(handle)); return { status: FileStatus.Fault, error: closeFault }; } }), randomUUID(), initialization().draft);
    expect(closed).toBe(1);
    expect(failed).toMatchObject({ status: InitializationStatus.Failed, phase: "commit", write_outcome: WriteOutcome.Uncertain,
      detail: { commit_result: { status: "storage_fault", code: injected.code }, platform_fault: injected }, close_fault: closeFault });
    expect((await read("journal/initial.jsonl")).length).toBe(0);
    expect((await session.open(PUBLICATION_MANIFEST_PATH)).status).toBe(FileStatus.Fault);
  });
  it("真实不覆盖发布保留已有入口和候选", async () => {
    const old = Buffer.from("existing manifest\n"), prepared = await new AtomicFilePublisher(session).prepare(PUBLICATION_MANIFEST_PATH, old);
    expect(prepared.status).toBe(CandidatePreparationStatus.Prepared);
    const failed = await initializeSimulationPublication(session, randomUUID(), initialization().draft);
    expect(failed).toMatchObject({ status: InitializationStatus.Failed, phase: "publish", code: "publication_failed",
      detail: { platform_fault: { code: "TARGET_EXISTS" } }, write_outcome: WriteOutcome.Uncertain });
    expect(await read(PUBLICATION_MANIFEST_PATH)).toEqual(old);
    expect((await read("journal/.manifest-initial.json")).length).toBeGreaterThan(0);
    expect((await read("journal/initial.jsonl")).length).toBeGreaterThan(0);
  }, 20000);
  it("入口发布后的重读失败不报告初始化成功", async () => {
    const failed = await initializeSimulationPublication(files({ open: async path => path === PUBLICATION_MANIFEST_PATH
      ? { status: FileStatus.Fault, error: injected } : session.open(path) }), randomUUID(), initialization().draft);
    expect(failed).toMatchObject({ status: InitializationStatus.Failed, phase: "verify", write_outcome: WriteOutcome.Uncertain,
      detail: { read_error: { phase: "manifest", detail: { platform_fault: { code: injected.code } } } } });
    expect((await read(PUBLICATION_MANIFEST_PATH)).length).toBeGreaterThan(0);
    expect((await new PublishedJournalReader(session, 2).read()).status).toBe(PublicationReadStatus.VerifiedPrefix);
  }, 20000);
});
