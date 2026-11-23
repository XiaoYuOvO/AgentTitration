import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CredentialOperation } from "../../../contracts/src/credential-update.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { ApiErrorCode, RequestStatus } from "../../../contracts/src/runtime.js";
import { createInitialCredentialPreparation, verifyRuntimeCredentials } from "../../src/infrastructure/runtime/initial-credentials.js";
import { RuntimeCredentialUpdates } from "../../src/infrastructure/runtime/runtime-credential-updates.js";
import { ClientPurpose, EntityKind } from "../../../contracts/src/common.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { SimulationOperation } from "../../../contracts/src/simulation-commit.js";
import { FileStatus, RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../src/ports/platform.js";
import type { FileResult, RuntimeLease } from "../../src/ports/platform.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import type { RuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import { CandidatePreparationStatus, AtomicFilePublisher } from "../../src/infrastructure/persistence/candidate-file.js";
import { PUBLICATION_MANIFEST_PATH, PublicationReadStatus } from "../../src/infrastructure/persistence/publication-types.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createJournalPublication } from "../fixtures/journal-publication.js";

const worker_entry = new URL("../../../dist/shared-service/src/infrastructure/platform/file-session-worker.js", import.meta.url);
function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(JSON.stringify(result.error));
  return result.value;
}
describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("真实Worker首次发布", () => {
  let root: string, ownership: WindowsRuntimeOwnership, lease: RuntimeLease, session: RuntimeWritableFileSession;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "at-first-publication-"));
    await mkdir(join(root, "实验"));
    await mkdir(join(root, "journal", "generations"), { recursive: true });
    await mkdir(join(root, "journal", "baselines"));
    ownership = new WindowsRuntimeOwnership();
    const acquired = await ownership.acquire(root);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    lease = acquired.lease;
    session = value(await startRuntimeWritableFileSession({ ownership, lease, worker_entry }));
  });
  afterEach(async () => {
    expect((await session.shutdown()).status).toBe("ok");
    expect((await ownership.release(lease)).status).toBe(RuntimeReleaseStatus.Released);
    if (dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith("at-first-publication-")) throw new Error("测试目录超出预期范围。");
    await rm(root, { recursive: true, force: true });
  }, 30000);
  async function prepare(path: string, bytes: Uint8Array): Promise<void> {
    const prepared = await new AtomicFilePublisher(session).prepare(path, bytes);
    if (prepared.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(prepared));
  }
  async function read(path: string): Promise<Buffer> {
    const opened = value(await session.open(path));
    try { return Buffer.from(value(await session.read(opened, { offset: 0, max_bytes: 1048576 })).bytes); }
    finally { value(await session.close(opened)); }
  }
  it("凭据替换复核双方摘要，固定入口回读新内容", async () => {
    value(await session.ensureDirectory("credentials"));
    const candidate_id = randomUUID(), path = "credentials/access.json", source = `credentials/.access-${candidate_id}.json`;
    const oldBytes = Buffer.from("old"), nextBytes = Buffer.from("new");
    const evidence = (bytes: Buffer) => ({ byte_length: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    const expected_current = evidence(oldBytes), expected_source = evidence(nextBytes);
    await prepare(path, oldBytes);
    await prepare(source, nextBytes);
    for (const wrong of [{ expected_current: expected_source, expected_source }, { expected_current, expected_source: expected_current }]) {
      expect(await session.replaceCredentials({ candidate_id, ...wrong })).toMatchObject({ status: FileStatus.Fault, error: { write_outcome: "not_started" } });
      expect(await read(path)).toEqual(oldBytes);
      expect(await read(source)).toEqual(nextBytes);
    }
    value(await session.replaceCredentials({ candidate_id, expected_current, expected_source }));
    expect(await read(path)).toEqual(nextBytes);
    expect((await session.open(source)).status).toBe(FileStatus.Fault);
  });
  it("凭据实际替换后回执丢失，暂停目标认证并按磁盘版本恢复", async () => {
    value(await session.ensureDirectory("credentials"));
    expect((await createInitialCredentialPreparation()(session)).status).toBe(CandidatePreparationStatus.Prepared);
    const authority = await verifyRuntimeCredentials(session), path = "credentials/access.json";
    const tokens = () => read(path).then(bytes => JSON.parse(bytes.toString("utf8")).entries);
    const before = await tokens(), input = { purpose: ClientPurpose.Vision, operation: CredentialOperation.Rotate, expected_credential_version: 1 };
    const store = new RuntimeCredentialUpdates({ ...session, async replaceCredentials(update) {
      value(await session.replaceCredentials(update));
      return { status: FileStatus.Fault, error: { operation: "replace_credentials", phase: "publish", code: "TEST",
        platform_code: null, message: "回执丢失", write_outcome: WriteOutcome.Uncertain } };
    } }, authority, () => true);
    const execution = await store.execute(input, () => true);
    expect(execution).toMatchObject({ status: RequestStatus.Unknown, result: null });
    expect(store.check(input)?.code).toBe(ApiErrorCode.StorageUnavailable);
    const after = await tokens();
    const auth = (token: string) => authority.authenticate("Bearer " + token).status;
    expect([auth(before.vision.token), auth(after.vision.token), auth(before.management.token)]).toEqual(["rejected", "rejected", "authenticated"]);
    const recovered = await verifyRuntimeCredentials(session);
    expect(recovered.version(input.purpose)).toBe(2);
    expect(recovered.authenticate("Bearer " + after.vision.token).status).toBe("authenticated");
  });
  it("首次发布Unicode候选，冲突和异父目录保持原文件", async () => {
    const source_path = "实验/.候选😀.bin", target_path = "实验/已发布.bin", bytes = new Uint8Array([0, 128, 255, 10]);
    await prepare(source_path, bytes);
    expect(await session.publishCreateOnly({ source_path, target_path })).toEqual({ status: "published", error: null });
    expect(await read(target_path)).toEqual(Buffer.from(bytes));
    expect((await session.open(source_path)).status).toBe("fault");
    const next = "实验/.候选二.bin", replacement = Buffer.from("replacement");
    await prepare(next, replacement);
    expect(await session.publishCreateOnly({ source_path: next, target_path })).toMatchObject({ status: "unchanged", error: { code: "TARGET_EXISTS", write_outcome: "not_started" } });
    expect(await read(target_path)).toEqual(Buffer.from(bytes));
    expect(await read(next)).toEqual(replacement);
    expect(await session.publishCreateOnly({ source_path: next, target_path: "journal/unexpected.bin" })).toMatchObject({ status: "unchanged", error: { code: "INVALID_PUBLICATION_PATHS" } });
    expect(await session.publishCreateOnly({ source_path: next, target_path: "实验/第二.bin" })).toEqual({ status: "published", error: null });
    expect(await read("实验/第二.bin")).toEqual(replacement);
  }, 20000);
  it("源内容不符时保留文件，入队后修改期望不改变真实发布", async () => {
    const source_path = "实验/.源绑定.bin", target_path = "实验/已绑定.bin", bytes = Buffer.alloc(200000, 0x61);
    await prepare(source_path, bytes);
    const expected_source = { byte_length: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    for (const wrong of [{ ...expected_source, byte_length: bytes.length - 1 }, { ...expected_source, sha256: "0".repeat(64) }]) {
      expect(await session.publishCreateOnly({ source_path, target_path, expected_source: wrong })).toMatchObject({
        status: "unchanged", error: { code: "SOURCE_CONTENT_MISMATCH", write_outcome: "not_started" } });
      expect(await read(source_path)).toEqual(bytes);
      expect((await session.open(target_path)).status).toBe("fault");
    }
    const running = session.publishCreateOnly({ source_path, target_path, expected_source });
    expected_source.sha256 = "0".repeat(64);
    expect(await running).toEqual({ status: "published", error: null });
    expect(await read(target_path)).toEqual(bytes);
  }, 20000);
  it("经候选准备首次发布初始化入口，再从真实文件重建设备和库存", async () => {
    const base = createActionContext(), segment_id = randomUUID(), path = "journal/active.jsonl";
    const file = value(await session.createExclusive(path));
    const writer = new AuthoritativeJournalStore({ files: session, handle: file, codec: createSimulationJournalCodec(),
      service_instance_id: randomUUID(), segment_id, storage_epoch: 1, initial_offset: 0, last_durable_boundary: null, enable_simulation_commits: true });
    try {
      expect((await writer.commit({ event_type: JournalEventType.SimulationInitialized, commit_id: randomUUID(),
        correlation: { operation_id: randomUUID() }, input_event_ids: [], settlement_keys: [],
        payload: { operation: SimulationOperation.Initialize, mock: true, initialization_evidence_id: fixtureId(205), snapshot: base.task.value.snapshot },
        changes: [{ entity_kind: EntityKind.Device, entity_id: base.device.entity_id, expected_version: 0, replacement: base.device },
          ...base.inventories.map(entry => ({ entity_kind: EntityKind.Inventory as const, entity_id: entry.entity_id, expected_version: 0, replacement: entry }))],
      })).status).toBe("durable");
    } finally { value(await session.close(file)); }
    const publication = createJournalPublication(segment_id, path), source_path = "journal/.manifest-first.json";
    for (const [name, bytes] of Object.entries(publication.files)) await prepare(name === PUBLICATION_MANIFEST_PATH ? source_path : name, bytes);
    expect(await session.publishCreateOnly({ source_path, target_path: PUBLICATION_MANIFEST_PATH })).toEqual({ status: "published", error: null });
    const reader = new PublishedJournalReader(session, 2), result = await reader.read();
    if (result.status !== PublicationReadStatus.VerifiedPrefix) throw new Error(JSON.stringify(result));
    expect(reader.readDevice(base.device.entity_id)).toEqual(writer.readDevice(base.device.entity_id));
    for (const inventory of base.inventories) expect(reader.readInventory(inventory.entity_id)).toEqual(writer.readInventory(inventory.entity_id));
    expect(reader.readTask(base.task.entity_id)).toBeNull();
    expect(reader.status().last_verified_boundary?.record_seq).toBe(1);
    expect(await read(PUBLICATION_MANIFEST_PATH)).toEqual(Buffer.from(publication.files[PUBLICATION_MANIFEST_PATH]!));
  }, 30000);
});
