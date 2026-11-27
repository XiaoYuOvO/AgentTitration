import { ActionDecisionRegistry } from "../../src/application/actions/decision/index.js";
import { LocalTaskRunner, LocalTaskRunStatus } from "../../src/application/tasks/actions/local-task-runner.js";
import { buildTaskAcceptance } from "../../src/application/tasks/core/task-acceptance.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { LabFileFormat } from "../../../contracts/src/lab-data-export.js";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import { fixtureSnapshot } from "../../src/infrastructure/runtime/runtime-calibration-records.js";
import { publishedLabCatalog } from "../../src/infrastructure/runtime/runtime-lab-catalog.js";
import { previewLabChanges } from "../../src/domain/lab-data-changes.js";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { PhysicalBasis, StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { RecoveredServiceApplicationStartup } from "../../src/infrastructure/runtime/recovered-wait-application.js";
import { INITIAL_RUNTIME_PATHS } from "../../../contracts/src/service-config.js";
import { ServiceOperation } from "../../../contracts/src/service-requests.js";
import { createHash, randomUUID } from "node:crypto";
import { zstdDecompressSync } from "node:zlib";
import { RuntimeLabExports } from "../../src/infrastructure/runtime/runtime-lab-exports.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { QueryStatus } from "../../../contracts/src/service-requests.js";
import { RuntimeJournalArchives } from "../../src/infrastructure/runtime/runtime-journal-archives.js";
import { appendFile, link, mkdir, mkdtemp, readFile, readdir, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RuntimeInitializationStatus } from "../../../contracts/src/runtime-initialization.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { FileOpenMode, FileStatus, PublicationStatus, RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../src/ports/platform.js";
import type { FileHandle, FileResult, PlatformFault, RuntimeLease } from "../../src/ports/platform.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import type { RuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import { initializeRuntime } from "../../src/infrastructure/runtime/initialize-runtime.js";
import { recoverRuntimeJournal } from "../../src/infrastructure/runtime/recover-runtime-journal.js";
import { RuntimeRecoveryPhase, RuntimeRecoveryStatus } from "../../src/infrastructure/runtime/runtime-recovery-types.js";
import type { RuntimeRecoveryFiles, RuntimeRecoveryResult } from "../../src/infrastructure/runtime/runtime-recovery-types.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { RUNTIME_VISION_RESOURCES_PATH } from "../../src/infrastructure/runtime/runtime-configuration.js";
import { createAcceptanceResourcesFixture } from "../fixtures/acceptance-resources.js";

import { VisionArtifactKind, VisionArtifactStatus, type SavedVisionArtifact, type VisionArtifact } from "../../../contracts/src/vision-artifact.js";
import { artifactPath } from "../../src/infrastructure/runtime/runtime-vision-artifacts.js";
import { visionReadyObservationRuntime } from "../fixtures/vision-ready-observation.js";

const worker_entry = new URL("../../../dist/shared-service/src/infrastructure/platform/file-session-worker.js", import.meta.url);
const injected: PlatformFault = { operation: "test", phase: "test", code: "INJECTED_FAILURE", platform_code: null,
  message: "Injected recovery failure.", write_outcome: WriteOutcome.Uncertain };
function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(JSON.stringify(result.error));
  return result.value;
}
function ready(result: RuntimeRecoveryResult) {
  if (result.status !== RuntimeRecoveryStatus.Ready) throw new Error(JSON.stringify(result));
  return result;
}
describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("真实运行目录日志恢复装配", () => {
  let root: string, runtime: string, ownership: WindowsRuntimeOwnership, lease: RuntimeLease, session: RuntimeWritableFileSession;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "at-runtime-recovery-")); runtime = join(root, "runtime");
    const initialized = await initializeRuntime(runtime, worker_entry);
    expect(initialized.result.status).toBe(RuntimeInitializationStatus.Initialized);
    ownership = new WindowsRuntimeOwnership();
    const acquired = await ownership.acquire(runtime);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    lease = acquired.lease; session = value(await startRuntimeWritableFileSession({ ownership, lease, worker_entry }));
  }, 60000);
  afterEach(async () => {
    expect((await session.shutdown()).status).toBe(FileStatus.Ok);
    expect((await ownership.release(lease)).status).toBe(RuntimeReleaseStatus.Released);
    const target = resolve(root);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("at-runtime-recovery-")) throw new Error("测试目录超出预期范围。");
    await rm(target, { recursive: true, force: true });
  }, 30000);
  const input = () => ({ service_instance_id: randomUUID(), storage_epoch: 2 });
  function files(overrides: Partial<RuntimeRecoveryFiles>): RuntimeRecoveryFiles { return { ...session, ...overrides }; }
  async function seed(recovery: ReturnType<typeof ready>, now_ms: number, cancel = true) {
    const task_id = randomUUID(), correlation = { purpose: ClientPurpose.Mcp, task_id, operation_id: randomUUID() };
    const { snapshot, config } = recovery.configuration, writer = recovery.writer;
    const draft = buildTaskAcceptance({ submitted_plan: { move_list: [{ action: ActionType.Wait, seconds: 1 }] }, snapshot,
      context: { task_id, action_ids: [randomUUID()], commit_id: randomUUID(), correlation, now_ms } });
    expect((await writer.commit(draft)).status).toBe(WriteStatus.Durable);
    if (cancel) {
      const actor = new LocalTaskRunner({ initial_task: writer.readTask(task_id)!, registry: new ActionDecisionRegistry(), commits: writer,
        storage: () => ({ writable: true, storage_epoch: writer.status().storage_epoch }), context: () => ({
          device: writer.readDevice(config.data.simulation_device_id)!, inventories: [], facts: [], now_ms }) });
      const result = await actor.execute({ operation: { kind: TaskCommitOperation.Cancel, expected_task_version: 1 },
        commit_id: randomUUID(), correlation: { ...correlation, operation_id: randomUUID() } });
      expect(result.status, JSON.stringify(result)).toBe(LocalTaskRunStatus.Published);
    }
    return { task_id, draft };
  }

  it("闭段校验失败仍可读写，重试发布后等待旧查询并回收两种表示", async () => {
    const archives = new RuntimeJournalArchives(lease.identity, new URL("./journal-archive-worker.js", worker_entry));
    const first = ready(await recoverRuntimeJournal(session, input(), archives));
    const path = "journal/archive-test.jsonl", target = join(runtime, path);
    const bytes = Buffer.from("跨帧日志0123456789\n".repeat(40000));
    const file = { path, byte_length: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    await writeFile(target, bytes);
    let finish!: () => void;
    const release = new Promise<void>(resolve => { finish = resolve; });
    try {
      archives.schedule([{ ...file, sha256: "0".repeat(64) }]);
      archives.start();
      await archives.drain();
      await expect(readFile(target + ".zstd")).rejects.toMatchObject({ code: "ENOENT" });
      expect((await readFile(target)).equals(bytes)).toBe(true);
      await seed(first, Date.now());
      const old = value(await session.openJournalSegment!(path));
      const reading = first.writer.withLogRead(async () => {
        try { await release; return value(await session.read(old, { offset: 262143, max_bytes: 4 })).bytes; }
        finally { value(await session.close(old)); }
      });
      archives.schedule([file]);
      try {
        await expect.poll(async () => (await readdir(join(runtime, "journal"))).includes("archive-test.jsonl.zstd")).toBe(true);
        expect((await readFile(target)).length).toBe(bytes.length);
        expect(zstdDecompressSync(await readFile(target + ".zstd")).equals(bytes)).toBe(true);
        const next = value(await session.openJournalSegment!(path));
        try {
          const offset = 524291;
          expect(Buffer.from(value(await session.read(next, { offset, max_bytes: 17 })).bytes)).toEqual(bytes.subarray(offset, offset + 17));
        } finally { value(await session.close(next)); }
      } finally { finish(); }
      expect(Buffer.from(await reading)).toEqual(bytes.subarray(262143, 262147));
      await archives.drain();
      await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
      const restarted = new RuntimeJournalArchives(lease.identity, new URL("./journal-archive-worker.js", worker_entry));
      await writeFile(target, bytes);
      await writeFile(target + ".zstd.tmp", "partial");
      restarted.schedule([file]);
      restarted.start();
      await restarted.drain();
      await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readFile(target + ".zstd.tmp")).rejects.toMatchObject({ code: "ENOENT" });
      expect(restarted.retire(file)).toBe(false);
      await restarted.drain();
      expect(restarted.retire(file)).toBe(true);
      restarted.stop();
      await expect(readFile(target + ".zstd")).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      finish(); archives.stop(); await archives.drain();
      value(await session.close(first.writer.activeHandle()));
    }
  }, 30000);

  it("到期产物按登记内容回收，按任务延后采样并在重启后重试", async () => {
    const first = ready(await recoverRuntimeJournal(session, input()));
    const now = Date.now(), expiredAt = now - 100 * 86400000;
    const expired = await seed(first, expiredAt), deferred = await seed(first, expiredAt), retained = await seed(first, now);
    const { ready: observation } = await visionReadyObservationRuntime(true);
    const rows = new Map<string, SavedVisionArtifact[]>();
    async function register(task: typeof expired, artifact: VisionArtifact, contents: Buffer) {
      const binding = { ...observation.binding, task_id: task.task_id, action_id: task.draft.changes[0].replacement.value.action_ids[0]! };
      const row = { binding, artifact, request_id: randomUUID(), event_id: randomUUID(), recorded_at: new Date().toISOString() };
      rows.set(task.task_id, [...rows.get(task.task_id) ?? [], row]);
      const path = join(runtime, artifactPath(binding, artifact));
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, contents);
      return path;
    }
    const good = Buffer.from("verified"), partial = Buffer.alloc(1048580, 23);
    const complete = { kind: VisionArtifactKind.Json, status: VisionArtifactStatus.Complete as const, artifact_id: randomUUID(),
      size_bytes: good.length, hash: createHash("sha256").update(good).digest("hex") };
    const incomplete = { kind: VisionArtifactKind.Video, status: VisionArtifactStatus.Incomplete as const, artifact_id: randomUUID(), size_bytes: null, hash: null };
    const replaced = await register(expired, complete, Buffer.from("modified"));
    const duplicate = await register(expired, { ...complete, artifact_id: randomUUID() }, good);
    const duplicateLink = join(dirname(duplicate), "copy.json");
    await link(duplicate, duplicateLink);
    const video = await register(expired, incomplete, partial);
    const missing = await register(expired, { ...incomplete, artifact_id: randomUUID(), status: VisionArtifactStatus.Missing }, good);
    const sibling = join(dirname(video), "unregistered.mkv");
    await writeFile(sibling, good);
    const protectedFile = await register(retained, { ...complete, artifact_id: randomUUID() }, good);
    const linked = await register(deferred, { ...incomplete, artifact_id: randomUUID(), status: VisionArtifactStatus.Writing }, partial);
    const alias = join(dirname(linked), "other.mkv");
    await link(linked, alias);
    const registrations = vi.spyOn(first.writer, "peekVisionArtifacts").mockImplementation(id => rows.get(id) ?? []);
    await first.writer.maintainRetention(now);
    expect(registrations).not.toHaveBeenCalledWith(retained.task_id);
    expect(first.writer.readPrunedTask(expired.task_id)?.pruned).toBe(true);
    expect(first.writer.readPrunedTask(deferred.task_id)).toBeNull();
    await expect(readFile(video)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await readFile(replaced)).toString()).toBe("modified");
    for (const path of [sibling, missing, protectedFile]) expect(await readFile(path)).toEqual(good);
    expect(await readFile(duplicate)).toEqual(good);
    await rm(duplicateLink);
    await rm(alias);
    await first.writer.maintainRetention(now);
    expect(first.writer.readPrunedTask(deferred.task_id)?.pruned).toBe(true);
    await expect(readFile(duplicate)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(linked)).rejects.toMatchObject({ code: "ENOENT" });
    value(await session.close(first.writer.activeHandle()));
    await writeFile(replaced, good);
    const archives = new RuntimeJournalArchives(lease.identity, new URL("./journal-archive-worker.js", worker_entry));
    const second = ready(await recoverRuntimeJournal(session, input(), archives));
    try {
      archives.start();
      await archives.drain();
      await expect(readFile(replaced)).rejects.toMatchObject({ code: "ENOENT" });
      expect(second.writer.readTask(retained.task_id)?.value.status).toBe(TaskStatus.Cancelled);
      for (const path of [sibling, missing, protectedFile]) expect(await readFile(path)).toEqual(good);
    } finally { archives.stop(); value(await session.close(second.writer.activeHandle())); }
  }, 60000);

  it("同一模拟布局从空目录登记来源和余量，执行和重启读取同一实体", async () => {
    const readInitial = async (path: string) => JSON.parse(await readFile(join(runtime, path), "utf8"));
    const layout = await readInitial(INITIAL_RUNTIME_PATHS.layout), snapshot = await readInitial(INITIAL_RUNTIME_PATHS.simulation);
    layout.layout_id = snapshot.layout.layout_id;
    for (const key of Object.keys(layout.fixed_source_bindings)) layout.fixed_source_bindings[key] = null;
    await Promise.all([
      writeFile(join(runtime, INITIAL_RUNTIME_PATHS.layout), JSON.stringify(layout)),
      writeFile(join(runtime, INITIAL_RUNTIME_PATHS.inventory), JSON.stringify({ schema_version: 1, inventories: [] })),
      writeFile(join(runtime, INITIAL_RUNTIME_PATHS.catalog), JSON.stringify({ schema_version: 1, drugs: [], batches: [], sources: [] })),
    ]);
    const first = ready(await recoverRuntimeJournal(session, input())), id = randomUUID();
    const base = first.configuration.catalog, current = () => publishedLabCatalog(base, first.writer.readLabCatalog(), key => first.writer.peekInventory(key));
    const publish = async (expected: number, ml: number) => {
      const catalog = current();
      const preview = previewLabChanges({ drugs: [], batches: [], sources: catalog.sources.rows, inventory: catalog.inventory.rows,
        layout: layout, required_waste_ids: catalog.layout.required_waste_ids }, [
        ...(expected === 1 ? [{ section: LabDataSchemaName.Sources as const, id, expected_version: 0, value: {
          kind: SourceContainerKind.Fixed as const, grid: null, batch_id: null, capacity_ml: 10, active: true } }] : []),
        { section: LabDataSchemaName.Inventory, action: LabDataSchemaName.Count, source_id: id, expected_inventory_version: expected,
          volume_ml: ml, observation: "模拟读数" },
      ], 10, randomUUID);
      if (preview.status !== QueryStatus.Ok) throw new Error(preview.error.message);
      return first.writer.recordLabChanges({ event_type: JournalEventType.LabDataCommitted, correlation: {
        purpose: ClientPurpose.Management, request_id: randomUUID() }, payload: { execution_inventory: true, base_hash: base.drugs.hash,
          inventory_base_hash: base.inventory.hash, changes: preview.data.changes, reason: "登记余量", authorization_source: "测试" } }, () => true);
    };
    try {
      expect((await publish(1, 7)).status).toBe(WriteStatus.Durable);
      expect(fixtureSnapshot(first.configuration.snapshot, current().layout.record, current().sources.rows).sources.map(row => row.source_id)).toEqual([id]);
      expect((await publish(2, 2)).status).toBe(WriteStatus.Durable);
      expect(current().inventory.rows).toMatchObject([{ source_id: id, version: 3, remaining: { numerator: "2000000" } }]);
      expect(first.writer.peekInventory(id)?.value.remaining).toEqual(current().inventory.rows[0]!.remaining);
    } finally { value(await session.close(first.writer.activeHandle())); }
    const second = ready(await recoverRuntimeJournal(session, input()));
    try {
      const live = publishedLabCatalog(second.configuration.catalog, second.writer.readLabCatalog(), key => second.writer.peekInventory(key));
      expect(live.inventory.rows).toMatchObject([{ source_id: id, version: 3, remaining: { numerator: "2000000" } }]);
      expect(live.inventory.rows[0]!.evidence_ids).toEqual(second.writer.peekInventory(id)?.value.evidence_ids);
    } finally { value(await session.close(second.writer.activeHandle())); }
  }, 60000);

  it("目录编辑刷盘失败时维持已发布视图，恢复按日志核对实际落盘的整组", async () => {
    let failSync = false;
    const wrapped = files({ sync: async handle => failSync ? { status: FileStatus.Fault, error: injected } : session.sync(handle) });
    const first = ready(await recoverRuntimeJournal(wrapped, input()));
    const changes = [randomUUID(), randomUUID()].map(id => ({ section: LabDataSchemaName.Drugs as const, id, expected_version: 0,
      record: { drug_id: id, version: 1, name: "试剂", cas_number: null, description: null } }));
    failSync = true;
    const write = await first.writer.recordLabChanges({ event_type: JournalEventType.LabDataCommitted,
      correlation: { purpose: ClientPurpose.Management, request_id: randomUUID() },
      payload: { base_hash: first.configuration.catalog.drugs.hash, changes, reason: "录入", authorization_source: "测试" } }, () => true);
    expect(write.status).toBe(WriteStatus.StorageFault);
    expect(first.writer.readLabCatalog().checkpoint()).toEqual([]);
    value(await session.close(first.writer.activeHandle()));
    const recovered = ready(await recoverRuntimeJournal(session, input()));
    expect(recovered.writer.readLabCatalog().checkpoint().map(row => row.change)).toEqual(changes);
    value(await session.close(recovered.writer.activeHandle()));
  }, 60000);

  it("导出基线创建失败和登记拒绝均回收本次文件，并保留冲突原件", async () => {
    const recovery = ready(await recoverRuntimeJournal(session, input()));
    const store = new RuntimeLabExports(session, recovery.writer, lease.identity, () => recovery.configuration.config.limits);
    const id = randomUUID(), path = join(runtime, "artifacts/exports", id);
    const candidate = await store.prepare(id, { scope: [LabDataSchemaName.Inventory], format: LabFileFormat.Xlsx }, recovery.configuration.catalog);
    if (candidate.status !== QueryStatus.Ok) throw new Error(candidate.error.message);
    const correlation = { purpose: ClientPurpose.Management, request_id: randomUUID() } as const;
    await writeFile(path + ".json", "已有文件");
    expect(await store.save(candidate.data, correlation, () => true)).toBeNull();
    await expect(readFile(path + ".xlsx")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path + ".json", "utf8")).toBe("已有文件");
    await rm(path + ".json");
    let checks = 0;
    expect(await store.save(candidate.data, correlation, () => ++checks === 1)).toMatchObject({ status: WriteStatus.Rejected });
    for (const ext of [".json", ".xlsx"]) await expect(readFile(path + ext)).rejects.toMatchObject({ code: "ENOENT" });
    const recordExport = recovery.writer.recordLabExport.bind(recovery.writer);
    const record = vi.spyOn(recovery.writer, "recordLabExport");
    record.mockImplementationOnce(async (...args) => {
      await writeFile(path + ".json", Buffer.alloc(candidate.data.baseline.length));
      return recordExport(...args);
    });
    checks = 0;
    expect(await store.save(candidate.data, correlation, () => ++checks === 1)).toMatchObject({ code: ApiErrorCode.StorageUnavailable,
      details: { paths: ["artifacts/exports/" + id + ".json"] } });
    await expect(readFile(path + ".xlsx")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path + ".json")).toEqual(Buffer.alloc(candidate.data.baseline.length));
    expect(recovery.writer.readLabExport(id)).toBeFalsy();
    await rm(path + ".json");
    record.mockResolvedValueOnce({ status: WriteStatus.StorageFault, phase: "sync", code: "INJECTED_FAILURE",
      write_outcome: WriteOutcome.Uncertain, attempted_event_id: null, last_durable_boundary: recovery.receipt, storage_epoch: 2 });
    expect(await store.save(candidate.data, correlation, () => true)).toMatchObject({ status: WriteStatus.StorageFault });
    expect(await readFile(path + ".xlsx")).toEqual(candidate.data.bytes);
    expect(await readFile(path + ".json")).toEqual(candidate.data.baseline);
    value(await session.close(recovery.handle));
  }, 60000);

  it("交错到期任务按结束时间清理，非零基线恢复后可写且保护未结任务", async () => {
    const now = Date.now(), day = 86400000;
    const first = ready(await recoverRuntimeJournal(session, input()));
    const retained = await seed(first, now - day), old = await seed(first, now - 100 * day);
    const active = await seed(first, now - 110 * day, false), old2 = await seed(first, now - 92 * day);
    const id = randomUUID(), record = { drug_id: id, version: 1, name: "保留药品", cas_number: null, description: null };
    const base = first.configuration.catalog.layout, layout = { ...base.record, version: base.record.version + 1,
      source_grid: { ...base.record.source_grid, origin: { x: 2, y: 3 } } };
    const exportReceipt = { schema_version: 1 as const, export_id: randomUUID(), data_identity: { directory_file_id: "22", volume_id: "11" },
      scope: [LabDataSchemaName.Drugs as const], format: LabFileFormat.Json as const, sha256: "c".repeat(64), byte_length: 234 };
    expect((await first.writer.recordLabExport({ event_type: JournalEventType.LabDataExported,
      correlation: { purpose: ClientPurpose.Management, request_id: randomUUID() }, payload: exportReceipt }, () => true)).status).toBe(WriteStatus.Durable);
    const inventories = first.configuration.catalog.inventory, initial = inventories.rows[0]!;
    const counted = { ...initial, version: initial.version + 1, remaining: { numerator: "0", denominator: "1" },
      knowledge: StateCertainty.Known as const, basis: PhysicalBasis.OperatorDeclared, evidence_ids: [randomUUID()] };
    const stockChange = { section: LabDataSchemaName.Inventory as const, id: initial.source_id, expected_version: initial.version,
      record: counted, adjustment: { action: LabDataSchemaName.Count as const, volume_ml: 0, observation: "确认液源为空" } };
    expect((await first.writer.recordLabChanges({ event_type: JournalEventType.LabDataCommitted,
      correlation: { purpose: ClientPurpose.Management, request_id: randomUUID() }, payload: { base_hash: first.configuration.catalog.drugs.hash,
        layout_base_hash: base.hash, inventory_base_hash: inventories.hash, changes: [{ section: LabDataSchemaName.Drugs, id, expected_version: 0, record },
          { section: LabDataSchemaName.Layout, id: layout.layout_id, expected_version: base.record.version, record: layout }, stockChange], reason: "录入", authorization_source: "测试" } }, () => true)).status)
      .toBe(WriteStatus.Durable);
    const last = first.writer.status().last_durable_boundary!;
    await first.writer.maintainRetention(now);
    expect(first.writer.status().fault).toBeNull();
    expect(first.writer.activeGeneration()!.baseline.through_record_hash).toBe(last.record_hash);
    expect(first.writer.readTask(active.task_id)?.value.status).toBe(TaskStatus.Accepted);
    expect(first.writer.archivedLogs(retained.task_id)).toHaveLength(2);
    expect(first.writer.archivedLogs(old.task_id)).toHaveLength(0);
    for (const task of [old, old2]) expect(first.writer.readPrunedTask(task.task_id)).toMatchObject({ pruned: true, status: TaskStatus.Cancelled });
    expect((await first.writer.commit(old.draft)).status).toBe(WriteStatus.AlreadyCommitted);
    await expect(readFile(join(runtime, first.publication.generation.active_segment.path))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(runtime, "journal/initial.jsonl"))).rejects.toMatchObject({ code: "ENOENT" });
    const contents = await readFile(join(runtime, first.writer.activeGeneration()!.baseline.path), "utf8");
    expect(contents).not.toContain(old.draft.changes[0].replacement.value.action_ids[0]);
    expect(contents).toContain(retained.draft.changes[0].replacement.value.action_ids[0]);
    const added = await seed(first, now);
    value(await session.close(first.writer.activeHandle()));
    const second = ready(await recoverRuntimeJournal(session, { ...input(), storage_epoch: 3 }));
    expect(second.writer.readLabExport(exportReceipt.export_id)).toEqual(exportReceipt);
    expect(second.writer.readLabCatalog().checkpoint()).toMatchObject([{ initial_version: 0, change: { record } },
      { initial_version: base.record.version, layout_base_hash: base.hash, change: { record: layout } },
      { initial_version: initial.version, inventory_base_hash: inventories.hash, change: stockChange }]);
    expect(second.writer.readTask(added.task_id)?.value.status).toBe(TaskStatus.Cancelled);
    expect(second.writer.readTask(active.task_id)?.value.status).toBe(TaskStatus.Interrupted);
    expect(second.writer.readPrunedTask(old.task_id)?.pruned).toBe(true);
    expect(await second.writer.commit(old.draft)).toMatchObject({ status: WriteStatus.AlreadyCommitted, receipt: { storage_epoch: 3 } });
    await seed(second, now); value(await session.close(second.writer.activeHandle()));
    const manifest = join(runtime, "journal/manifest.json"), before = await readFile(manifest);
    const inventoryPath = join(runtime, first.configuration.config.data.inventory_path), originalInventory = await readFile(inventoryPath);
    const alteredInventory = JSON.parse(originalInventory.toString());
    alteredInventory.inventories.reverse();
    await writeFile(inventoryPath, JSON.stringify(alteredInventory));
    expect(await recoverRuntimeJournal(session, input())).toMatchObject({ status: RuntimeRecoveryStatus.Failed, phase: RuntimeRecoveryPhase.Read });
    expect(await readFile(manifest)).toEqual(before);
    await writeFile(inventoryPath, originalInventory);
    const layoutPath = join(runtime, first.configuration.config.data.layout_path), originalLayout = await readFile(layoutPath);
    await writeFile(layoutPath, JSON.stringify({ ...base.record, source_grid: layout.source_grid }));
    expect(await recoverRuntimeJournal(session, input())).toMatchObject({ status: RuntimeRecoveryStatus.Failed, phase: RuntimeRecoveryPhase.Read });
    expect(await readFile(manifest)).toEqual(before);
    await writeFile(layoutPath, originalLayout);
    const catalogPath = join(runtime, first.configuration.config.data.catalog_path);
    const altered = JSON.parse(await readFile(catalogPath, "utf8"));
    altered.drugs.push({ ...record, drug_id: randomUUID() });
    await writeFile(catalogPath, JSON.stringify(altered));
    expect(await recoverRuntimeJournal(session, input())).toMatchObject({ status: RuntimeRecoveryStatus.Failed, phase: RuntimeRecoveryPhase.Read });
    expect(await readFile(manifest)).toEqual(before);
  }, 60000);

  it.each([false, true])("发布中断后从固定入口恢复，发布记录已创建=%s", async published => {
    let fail = false;
    const wrapped = files({ publishCreateOnly: async input => {
      if (!fail) return session.publishCreateOnly(input);
      if (published) expect((await session.publishCreateOnly(input)).status).toBe(PublicationStatus.Published);
      return { status: PublicationStatus.Uncertain, error: injected };
    } });
    const first = ready(await recoverRuntimeJournal(wrapped, input()));
    const task = await seed(first, Date.now() - 100 * 86400000); fail = true;
    await first.writer.maintainRetention(); expect(first.writer.status().fault).not.toBeNull();
    expect(await readFile(join(runtime, first.publication.generation.active_segment.path))).not.toHaveLength(0);
    value(await session.close(first.writer.activeHandle()));
    const next = ready(await recoverRuntimeJournal(session, input()));
    expect(next.writer.readPrunedTask(task.task_id)?.pruned).toBe(true);
    await expect(readFile(join(runtime, first.publication.generation.active_segment.path))).rejects.toMatchObject({ code: "ENOENT" });
    value(await session.close(next.writer.activeHandle()));
  }, 60000);

  it("持锁启动只读取一次历史发布链，到期换代保留另一任务的分页记录", async () => {
    const first = ready(await recoverRuntimeJournal(session, input()));
    const expired = await seed(first, Date.now() - 100 * 86400000);
    const retained = await seed(first, Date.now());
    value(await session.close(first.writer.activeHandle()));
    const opened: string[] = [];
    const observed = files({ open: async path => {
      opened.push(path);
      return session.open(path);
    }, openJournalSegment: async path => {
      opened.push(path);
      return session.openJournalSegment!(path);
    } });
    const next = ready(await recoverRuntimeJournal(observed, input()));
    expect(opened.filter(path => path === "journal/manifest.json")).toHaveLength(1);
    expect(opened.filter(path => path === "journal/initial.jsonl")).toHaveLength(1);
    expect(next.writer.readPrunedTask(expired.task_id)?.pruned).toBe(true);
    expect(next.writer.archivedLogs(retained.task_id)).toHaveLength(2);
    value(await session.close(next.writer.activeHandle()));
  }, 60000);

  it("清理失败时保留同名替换文件并在下次维护重试", async () => {
    const originalPath = "journal/initial.jsonl", target = join(runtime, originalPath), original = await readFile(target);
    let replaced = false;
    const wrapped = files({ removeVerified: async ref => {
      if (ref.path === originalPath && !replaced) { replaced = true; await writeFile(target, "unrelated"); }
      return session.removeVerified(ref);
    } });
    const first = ready(await recoverRuntimeJournal(wrapped, input()));
    const task = await seed(first, Date.now() - 95 * 86400000);
    await first.writer.maintainRetention(); expect(first.writer.status().fault).toBeNull();
    expect(await readFile(target, "utf8")).toBe("unrelated");
    expect(first.writer.readPrunedTask(task.task_id)?.pruned).toBe(true);
    await writeFile(target, original); await first.writer.maintainRetention();
    await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
    value(await session.close(first.writer.activeHandle()));
  }, 60000);

  it("常驻服务重载保留期和维护间隔后清理到期任务，保留活跃任务与日志游标", async () => {
    const start = Date.now(), day = 86400000;
    const first = ready(await recoverRuntimeJournal(session, input()));
    const older = await seed(first, start - 2 * day), recent = await seed(first, start - 3600000);
    const active = await seed(first, start - 2 * day, false);
    value(await session.close(first.writer.activeHandle()));
    const configPath = join(runtime, "config/service.json"), config = JSON.parse(await readFile(configPath, "utf8"));
    const creds = JSON.parse(await readFile(join(runtime, INITIAL_RUNTIME_PATHS.credentials), "utf8"));
    const auth = first.authority.authenticate("Bearer " + creds.entries.mcp.token);
    if (!("principal" in auth)) throw new Error("Missing test principal.");
    const service_instance_id = randomUUID();
    const host = await new RecoveredServiceApplicationStartup(new URL("./journal-archive-worker.js", worker_entry)).start({ files: session, authority: first.authority,
      service_instance_id, runtime_identity: lease.identity });
    host.activate();
    const query = (id: string) => host.application.query(ServiceOperation.TaskGet, auth.principal, { task_id: id });
    const logs = (id: string, cursor?: string) => host.application.query(ServiceOperation.TaskLogsGet, auth.principal, { task_id: id, limit: 1, ...(cursor ? { cursor } : {}) });
    try {
      expect(await query(older.task_id)).toMatchObject({ data: { status: TaskStatus.Cancelled, budgets: [] } });
      const before = await logs(recent.task_id);
      if (!("data" in before) || !before.data.next_cursor) throw new Error("Expected a cursor before retention.");
      Object.assign(config.limits, { page_default: 1, page_max: 1 });
      Object.assign(config.persistence, { detail_retention_days: 1, maintenance_interval_ms: 100 });
      await writeFile(configPath, JSON.stringify(config));
      const manager = first.authority.authenticate("Bearer " + creds.entries.management.token);
      if (!("principal" in manager)) throw new Error("Missing management principal.");
      expect(await host.application.reloadConfig?.({ principal: manager.principal, request_id: randomUUID(), service_instance_id }, 1))
        .toMatchObject({ record: { result: { config_revision: 2, changed: true } } });
      const task_id = recent.task_id;
      expect(await host.application.query(ServiceOperation.TaskLogsGet, auth.principal, { task_id, limit: 2 }))
        .toMatchObject({ error: { code: "INVALID_REQUEST" } });
      expect(await host.application.query(ServiceOperation.TaskLogsGet, auth.principal, { task_id }))
        .toMatchObject({ data: { items: [expect.objectContaining({ task_id })], next_cursor: expect.any(String) } });
      await expect.poll(() => query(older.task_id), { timeout: 10000 }).toMatchObject({ data: { task_id: older.task_id, pruned: true } });
      expect(await logs(older.task_id)).toMatchObject({ data: { items: [], pruned: true, next_cursor: null } });
      expect(await query(active.task_id)).toMatchObject({ data: { status: TaskStatus.Interrupted } });
      expect(await logs(recent.task_id, before.data.next_cursor)).toMatchObject({ data: { items: [{ record_seq: before.data.items[0]!.record_seq + 1 }] } });
      const page = await logs(recent.task_id); if (!("data" in page) || !page.data.next_cursor) throw new Error("Missing retained history.");
      const next = await logs(recent.task_id, page.data.next_cursor);
      expect(next).toMatchObject({ data: { items: [{ task_id: recent.task_id, record_seq: page.data.items[0]!.record_seq + 1 }] } });
    } finally { host.stop(); await host.drain(); }
  }, 60000);

  it("缺少发布子目录的旧目录恢复并交接新段，原文件保持原字节", async () => {
    const path = join(runtime, "journal", "publications");
    expect(resolve(path)).toBe(join(resolve(root), "runtime", "journal", "publications"));
    await rmdir(path);
    const original = await readFile(join(runtime, "journal", "initial.jsonl")), manifest = await readFile(join(runtime, "journal", "manifest.json"));
    const recovered = ready(await recoverRuntimeJournal(session, input()));
    expect(recovered.configuration.resources).toEqual({ schema_version: 1, projects: [], models: [], batches: [] });
    expect(recovered.receipt.record_seq).toBe(2);
    expect(recovered.writer.status()).toMatchObject({ recovery_pending: false, pending_tail_isolations: 0, fault: null });
    expect(recovered.writer.readDevice(recovered.configuration.config.data.simulation_device_id)?.value.communication_generation).toBeNull();
    const reader = new PublishedJournalReader(session, 3);
    expect((await reader.read()).status).toBe("verified_prefix");
    expect(reader.status().last_verified_boundary?.record_hash).toBe(recovered.receipt.record_hash);
    expect(await readFile(join(runtime, "journal", "initial.jsonl"))).toEqual(original);
    expect(await readFile(join(runtime, "journal", "manifest.json"))).toEqual(manifest);
    expect((await readdir(path)).filter(name => !name.startsWith("."))).toHaveLength(1);
    value(await session.close(recovered.handle));
  }, 30000);
  it("从模型目录沿用指定 UUID 并登记新模型，重启复用登记且拒绝冲突", async () => {
    const catalog = join(root, "models"), mapPath = join(runtime, "data/vision-model-map.json");
    const configPath = join(runtime, "config/service.json"), config = JSON.parse(await readFile(configPath, "utf8"));
    config.vision.model_directory = catalog;
    await writeFile(configPath, JSON.stringify(config));
    const baseline = createAcceptanceResourcesFixture(), old = baseline.models[0]!;
    await writeFile(join(runtime, RUNTIME_VISION_RESOURCES_PATH), JSON.stringify(baseline));
    const mapping = { schema_version: 1, bindings: [{ file: "ENDPOINT.onnx", model_id: old.model_id.toUpperCase() }] };
    await writeFile(mapPath, JSON.stringify(mapping));
    expect(await recoverRuntimeJournal(session, input())).toMatchObject({ phase: RuntimeRecoveryPhase.Configuration });
    await expect(readdir(catalog)).rejects.toMatchObject({ code: "ENOENT" });
    await mkdir(catalog);
    const metadata = { name: old.name, type: old.model_type, infer_size: [old.input_size.width, old.input_size.height],
      classes: Object.fromEntries(old.labels.map(label => [label.class_index, { id: label.label_id, name: label.name, color: label.color }])) };
    for (const name of ["endpoint", "another", "unpaired"]) await writeFile(join(catalog, name + ".onnx"), "model");
    await writeFile(join(catalog, "endpoint.JSON"), JSON.stringify(metadata));
    await writeFile(join(catalog, "another.json"), JSON.stringify({ ...metadata, classes: { 2: metadata.classes[0] } }));
    expect(await recoverRuntimeJournal(session, input())).toMatchObject({ phase: RuntimeRecoveryPhase.Configuration });
    const ids = join(runtime, "data/vision-model-ids");
    await expect(readdir(ids)).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(join(catalog, "another.json"), JSON.stringify({ ...metadata, name: "新模型" }));
    let published = 0;
    const interrupted = files({ publishCreateOnly: async request => {
      if (request.target_path.startsWith("data/vision-model-ids/") && ++published === 2) return { status: PublicationStatus.Uncertain, error: injected };
      return session.publishCreateOnly(request);
    } });
    expect(await recoverRuntimeJournal(interrupted, input())).toMatchObject({ phase: RuntimeRecoveryPhase.Configuration });
    const registrations = () => readdir(ids).then(names => names.filter(name => !name.startsWith(".")));
    const beforeRetry = await registrations();
    expect(beforeRetry).toHaveLength(1);
    const firstId = JSON.parse(await readFile(join(ids, beforeRetry[0]!), "utf8")).model_id;
    const first = ready(await recoverRuntimeJournal(session, input())), resources = first.configuration.resources;
    expect(resources.models).toHaveLength(2);
    expect(resources.models[1]).toEqual(old);
    expect(resources.projects).toEqual(baseline.projects);
    const added = resources.models[0]!;
    expect(added).toMatchObject({ name: "新模型", model_id: firstId });
    expect(added.model_id).not.toBe(old.model_id);
    value(await session.close(first.handle));
    expect(await registrations()).toHaveLength(2);
    const second = ready(await recoverRuntimeJournal(session, input()));
    expect(second.configuration.resources).toEqual(resources);
    value(await session.close(second.handle));
    await writeFile(mapPath, JSON.stringify({ ...mapping, bindings: [{ file: "endpoint.onnx", model_id: added.model_id }] }));
    expect(await recoverRuntimeJournal(session, input())).toMatchObject({ phase: RuntimeRecoveryPhase.Configuration });
    expect(await registrations()).toHaveLength(2);
  }, 60000);

  it("加载固定视觉资源，拒绝项目哈希错误的清单", async () => {
    const path = join(runtime, RUNTIME_VISION_RESOURCES_PATH), resources = createAcceptanceResourcesFixture();
    await writeFile(path, JSON.stringify(resources));
    const recovered = ready(await recoverRuntimeJournal(session, input()));
    expect(recovered.configuration.resources).toEqual(resources);
    value(await session.close(recovered.handle));

    resources.projects[0]!.content_hash = "0".repeat(64);
    await writeFile(path, JSON.stringify(resources));
    const rejected = await recoverRuntimeJournal(session, input());
    expect(rejected).toMatchObject({ status: RuntimeRecoveryStatus.Failed, phase: RuntimeRecoveryPhase.Configuration });
    expect("writer" in rejected).toBe(false);
  });
  it("尾隔离先保存维护记录，第二次恢复保留旧证据且不重复维护记录", async () => {
    const tail = Buffer.from('{"未完成":"内容');
    await appendFile(join(runtime, "journal", "initial.jsonl"), tail);
    const torn = await readFile(join(runtime, "journal", "initial.jsonl"));
    const first = ready(await recoverRuntimeJournal(session, input())), evidence = first.publication.generation.source_evidence[0]!;
    expect(first.receipt.record_seq).toBe(3);
    expect(await readFile(join(runtime, evidence.tail_path))).toEqual(tail);
    const records = (await readFile(join(runtime, first.publication.generation.active_segment.path), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    expect(records.map(record => record.event_type)).toEqual(["tail_isolated", "recovery_committed"]);
    expect(first.writer.status()).toMatchObject({ recovery_pending: false, pending_tail_isolations: 0 });
    value(await session.close(first.handle));
    const second = ready(await recoverRuntimeJournal(session, { ...input(), storage_epoch: 3 }));
    expect(second.receipt.record_seq).toBe(4);
    expect(second.publication.generation.source_evidence).toEqual(first.publication.generation.source_evidence);
    expect(await readFile(join(runtime, "journal", "initial.jsonl"))).toEqual(torn);
    expect(await readFile(join(runtime, evidence.tail_path))).toEqual(tail);
    value(await session.close(second.handle));
  }, 30000);
  it.each(["configuration", "journal"])("%s 拒绝时不准备目录或候选", async kind => {
    await writeFile(join(runtime, kind === "configuration" ? "config/service.json" : "journal/initial.jsonl"), "{}\n");
    let writes = 0;
    const forbidden = async (): Promise<FileResult<void>> => { writes++; throw new Error("Unexpected directory write."); };
    const result = await recoverRuntimeJournal(files({ ensureDirectory: forbidden }), input());
    expect(result).toMatchObject({ status: RuntimeRecoveryStatus.Failed, phase: kind === "configuration" ? RuntimeRecoveryPhase.Configuration : RuntimeRecoveryPhase.Read });
    expect("writer" in result).toBe(false); expect(writes).toBe(0);
    expect(await readdir(join(runtime, "journal", "publications"))).toEqual([]);
  });
  it("发布结果不确定时不打开新段，并保留候选", async () => {
    let opens = 0;
    const result = await recoverRuntimeJournal(files({ publishCreateOnly: async () => ({ status: PublicationStatus.Uncertain, error: injected }),
      openExisting: async (path, mode) => {
        if (mode === FileOpenMode.Append) { opens++; throw new Error("Unexpected append open."); }
        return session.openExisting(path, mode);
      } }), input());
    expect(result).toMatchObject({ status: RuntimeRecoveryStatus.Failed, phase: RuntimeRecoveryPhase.Publish,
      detail: { publication: { status: PublicationStatus.Uncertain } } });
    expect("writer" in result).toBe(false); expect(opens).toBe(0);
    expect((await readdir(join(runtime, "journal", "publications"))).filter(name => name.startsWith(".candidate-"))).toHaveLength(1);
  });
  it.each([false, true])("恢复或维护同步失败时停止交接，尾隔离=%s", async torn => {
    if (torn) await appendFile(join(runtime, "journal", "initial.jsonl"), '{"unfinished":');
    let active: FileHandle | null = null;
    const result = await recoverRuntimeJournal(files({ openExisting: async (path, mode) => {
      const opened = await session.openExisting(path, mode); if (mode === FileOpenMode.Append && opened.status === FileStatus.Ok) active = opened.value; return opened;
    }, sync: async handle => handle === active ? { status: FileStatus.Fault, error: injected } : session.sync(handle) }), input());
    expect(result).toMatchObject({ status: RuntimeRecoveryStatus.Failed, phase: torn ? RuntimeRecoveryPhase.Maintenance : RuntimeRecoveryPhase.Commit,
      detail: { write_result: { status: WriteStatus.StorageFault, write_outcome: WriteOutcome.Uncertain } }, close_fault: null });
    expect("writer" in result).toBe(false);
  });
  it("活动段回读失败时保留首个错误和独立关闭故障", async () => {
    let active: FileHandle | null = null, committed = false, activePath = "";
    const result = await recoverRuntimeJournal(files({ openExisting: async (path, mode) => {
      const opened = await session.openExisting(path, mode); if (mode === FileOpenMode.Append && opened.status === FileStatus.Ok) { active = opened.value; activePath = path; } return opened;
    }, sync: async handle => {
      const synced = await session.sync(handle); if (handle === active && synced.status === FileStatus.Ok) committed = true; return synced;
    }, open: async path => committed && path === activePath ? { status: FileStatus.Fault, error: injected } : session.open(path),
    close: async handle => { const closed = await session.close(handle); return handle === active ? { status: FileStatus.Fault, error: injected } : closed; } }), input());
    expect(result).toMatchObject({ status: RuntimeRecoveryStatus.Failed, phase: RuntimeRecoveryPhase.Verify,
      detail: { read_fault: { code: "open_failed", platform_fault: injected } }, close_fault: injected });
    expect("writer" in result).toBe(false);
  });
});
