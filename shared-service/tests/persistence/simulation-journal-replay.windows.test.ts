import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { FileOpenMode, FileStatus, PublicationStatus } from "../../src/ports/platform.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { ApiWriteResponseSchema } from "../../../contracts/src/service-http.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { createJournalPublication } from "../fixtures/journal-publication.js";
import { CandidatePreparationStatus } from "../../src/infrastructure/persistence/candidate-file.js";
import { prepareTailQuarantine } from "../../src/infrastructure/persistence/tail-quarantine.js";
import { prepareTailPublication, prepareCompletePublication, publishRecoveryPublication } from "../../src/infrastructure/persistence/tail-publication.js";
import { fixtureId } from "../fixtures/action-context.js";
import { recoveryCommitFixture } from "../fixtures/recovery-commit.js";
import { createHttpCliRuntime } from "../fixtures/http-cli-runtime.js";
import type { HttpCliRuntime } from "../fixtures/http-cli-runtime.js";

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("真实文件日志的模拟业务重放", () => {
  let runtime: HttpCliRuntime | undefined;
  afterEach(async () => { await runtime?.close(); }, 30000);
  it("从文件Worker重建500步结算并保存恢复记录，恢复查询不重发设备操作", async () => {
    const env = await createHttpCliRuntime();
    runtime = env;
    const submitted = await env.http("POST", "tasks", { ...env.plan, mock: true, confirm: true,
      request_id: randomUUID(), service_instance_id: env.service_instance_id }, ClientPurpose.Management, ApiWriteResponseSchema);
    const task_id = submitted.value.data?.task_id;
    if (typeof task_id !== "string") throw new Error("受理未返回任务身份。");
    await env.application.drain();
    await env.stopHeartbeat();
    const records = await env.records(), segment = records[0]?.segment_id, last = records.at(-1);
    if (!segment || !last) throw new Error("文件日志缺少段身份或末边界。");
    const original = await readFile(join(env.runtime_directory, env.journal_path)), tail = Buffer.from('{"未完成":"内容');
    const torn = Buffer.concat([original, tail]), evidence_id = randomUUID();
    const source_path = "证据/original.jsonl", tail_path = "证据/tail.bin", emptyPath = "数据/published-next.jsonl";
    const replacement_path = "数据/isolated-prefix.jsonl", publication = createJournalPublication(segment, source_path);
    publication.files[source_path] = torn;
    for (const [path, bytes] of Object.entries(publication.files)) {
      const target = join(env.runtime_directory, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: "wx" });
    }
    await mkdir(join(env.runtime_directory, "journal", "publications"));
    const originalManifest = await readFile(join(env.runtime_directory, "journal/manifest.json"));
    const operations = [...env.native_operations], tornReader = new PublishedJournalReader(env.journal_files, 2);
    expect((await tornReader.read()).status).toBe("incomplete_tail");
    const prepared = await prepareTailQuarantine(tornReader, env.journal_files, { evidence_id, tail_path, replacement_path });
    if (prepared.status !== CandidatePreparationStatus.Prepared || !prepared.replacement) throw new Error(JSON.stringify(prepared));
    expect(await readFile(join(env.runtime_directory, replacement_path))).toEqual(original);
    expect(await readFile(join(env.runtime_directory, tail_path))).toEqual(tail);
    expect(() => tornReader.recoverySource()).toThrow();
    const bundle = await prepareTailPublication(prepared, env.journal_files, { generation_id: randomUUID(),
      generation_path: "journal/generations/isolated.json", active_segment_id: randomUUID(), active_segment_path: emptyPath,
      publication_candidate_path: `journal/publications/.candidate-${randomUUID()}.json` });
    if (bundle.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(bundle));
    const committed = await publishRecoveryPublication(bundle, env.journal_files, 2);
    if (committed.status !== PublicationStatus.Published) throw new Error(JSON.stringify(committed));
    expect(await readFile(join(env.runtime_directory, "journal/manifest.json"))).toEqual(originalManifest);
    const activePath = "数据/complete-next.jsonl";
    const rotated = await prepareCompletePublication(committed.reader, env.journal_files, { generation_id: randomUUID(),
      generation_path: "journal/generations/complete-after-tail.json", active_segment_id: randomUUID(), active_segment_path: activePath,
      publication_candidate_path: `journal/publications/.candidate-${randomUUID()}.json` });
    if (rotated.status !== CandidatePreparationStatus.Prepared) throw new Error(JSON.stringify(rotated));
    expect(rotated.publication.generation.source_evidence).toEqual(bundle.publication.generation.source_evidence);
    const confirmed = await publishRecoveryPublication(rotated, env.journal_files, 2);
    if (confirmed.status !== PublicationStatus.Published) throw new Error(JSON.stringify(confirmed));
    const replay = confirmed.reader;
    expect(replay.readTask(task_id)).toEqual(env.writer.readTask(task_id));
    expect(replay.readTask(task_id)?.value).toMatchObject({ status: "succeeded", progress: { confirmed_steps: "500" },
      budgets: [{ used_steps: "500", reserved_steps: "0" }] });
    expect(replay.readInventory(env.source_id)).toEqual(env.writer.readInventory(env.source_id));
    expect(replay.status()).toMatchObject({ finished: true,
      last_verified_boundary: { storage_epoch: 2 }, error: null });
    expect(replay.status().last_verified_boundary?.record_seq).toBeGreaterThanOrEqual(last?.record_seq ?? 0);
    const task = replay.readTask(task_id), device = replay.readDevice(fixtureId(204));
    if (!task || !device) throw new Error("恢复查询缺少任务或设备。");
    const inventories = task.value.snapshot.sources.map(source => {
      const inventory = replay.readInventory(source.source_id);
      if (!inventory) throw new Error("恢复查询缺少来源库存。");
      return inventory;
    });
    const previous = replay.status().last_verified_boundary;
    if (!previous) throw new Error("恢复查询缺少日志边界。");
    expect(replay.readDevice(device.entity_id)).toEqual(device);
    expect(await env.records()).toEqual(records);
    const targetSegment = rotated.publication.generation.active_segment.segment_id;
    const created = await env.journal_files.openExisting(activePath, FileOpenMode.Append);
    if (created.status === FileStatus.Fault) throw new Error(created.error.message);
    try {
      const writer = new AuthoritativeJournalStore({ files: env.journal_files, handle: created.value, codec: createSimulationJournalCodec(),
        service_instance_id: randomUUID(), segment_id: targetSegment, initial_offset: 0, last_durable_boundary: previous,
        storage_epoch: 2, enable_simulation_commits: true, recovery_source: replay.recoverySource() });
      expect(writer.status()).toMatchObject({ recovery_pending: true, pending_tail_isolations: 1 });
      const isolated = await writer.recordTailQuarantine(evidence_id);
      expect(isolated).toMatchObject({ status: "durable", receipt: { record_seq: previous.record_seq + 1, segment_id: targetSegment } });
      expect(writer.status()).toMatchObject({ recovery_pending: true, pending_tail_isolations: 0 });
      expect(writer.readDevice(device.entity_id)).toEqual(device);
      const { candidate, draft } = recoveryCommitFixture({ recovery_event_id: randomUUID(), now_ms: Date.now(), device, tasks: [task], inventories },
        writer.status().last_durable_boundary!, randomUUID(), randomUUID());
      expect(candidate.interrupted_task_ids).toEqual([]);
      expect(candidate.changes).toHaveLength(1);
      expect(candidate.changes[0]?.replacement.value).toMatchObject({ communication_generation: null,
        resources: { UV: { position: { knowledge: "unknown", candidate: { value: 500 } } } } });
      expect(await writer.commit(draft)).toMatchObject({ status: "durable", receipt: { event_id: candidate.recovery_event_id, segment_id: targetSegment } });
      expect(await writer.recordTailQuarantine(evidence_id)).toEqual(isolated);
      expect(writer.status().recovery_pending).toBe(false);
      expect(replay.readDevice(device.entity_id)).toEqual(device);
      expect(env.writer.readDevice(device.entity_id)).toEqual(device);
      expect(await readFile(join(env.runtime_directory, env.journal_path))).toEqual(original);
      const recovered = new PublishedJournalReader(env.journal_files, 3);
      expect((await recovered.read()).status).toBe("verified_prefix");
      expect(recovered.status().last_verified_boundary?.record_seq).toBe(previous.record_seq + 2);
      expect(recovered.readTask(task_id)).toEqual(task);
      expect(recovered.readInventory(env.source_id)).toEqual(writer.readInventory(env.source_id));
      expect(recovered.readDevice(device.entity_id)).toEqual(writer.readDevice(device.entity_id));
      expect(recovered.readDevice(device.entity_id)?.value.resources.UV.position).toMatchObject({ knowledge: "unknown", candidate: { value: 500 } });
      expect(env.native_operations).toEqual(operations);
      expect(await env.records()).toEqual(records);
      expect(await readFile(join(env.runtime_directory, replacement_path))).toEqual(original);
      expect(await readFile(join(env.runtime_directory, source_path))).toEqual(torn);
      expect(await readFile(join(env.runtime_directory, tail_path))).toEqual(tail);
    } finally { expect((await env.journal_files.close(created.value)).status).toBe("ok"); }
  }, 40000);
});
