import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { FileStatus } from "../../src/ports/platform.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { TaskSubmitResponseSchema } from "../../../contracts/src/service-http.js";
import { PublicationReadStatus } from "../../src/infrastructure/persistence/publication-types.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { createJournalPublication } from "../fixtures/journal-publication.js";
import { CandidatePreparationStatus } from "../../src/infrastructure/persistence/candidate-file.js";
import { prepareTailIsolation } from "../../src/infrastructure/persistence/tail-isolation.js";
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
      request_id: randomUUID(), service_instance_id: env.service_instance_id }, ClientPurpose.Management, TaskSubmitResponseSchema);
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
    const operations = [...env.native_operations], tornReader = new PublishedJournalReader(env.journal_files, 2);
    expect((await tornReader.read()).status).toBe("incomplete_tail");
    const prepared = await prepareTailIsolation(tornReader, env.journal_files, { evidence_id, tail_path, replacement_path });
    if (prepared.status !== CandidatePreparationStatus.Prepared || !prepared.replacement) throw new Error(JSON.stringify(prepared));
    expect(await readFile(join(env.runtime_directory, replacement_path))).toEqual(original);
    expect(await readFile(join(env.runtime_directory, tail_path))).toEqual(tail);
    expect(() => tornReader.recoverySource()).toThrow();
    await writeFile(join(env.runtime_directory, emptyPath), new Uint8Array(), { flag: "wx" });
    publication.generation.previous_generation_id = publication.generation.generation_id;
    publication.generation.generation_id = randomUUID();
    publication.generation.closed_segments = [prepared.replacement];
    publication.generation.source_evidence = [prepared.evidence];
    publication.generation.active_segment = { path: emptyPath, segment_id: randomUUID(), first_record_seq: last.record_seq + 1, prev_record_hash: last.record_hash };
    publication.manifest.generation_id = publication.generation.generation_id;
    publication.manifest.generation_path = "journal/generations/isolated.json";
    publication.refresh();
    await writeFile(join(env.runtime_directory, publication.manifest.generation_path), publication.files[publication.manifest.generation_path]!, { flag: "wx" });
    await writeFile(join(env.runtime_directory, "journal/manifest.json"), publication.files["journal/manifest.json"]!);
    const replay = new PublishedJournalReader(env.journal_files, 2);
    const result = await replay.read();
    if (result.status !== PublicationReadStatus.VerifiedPrefix) throw new Error(JSON.stringify(result.error));
    const summary = result.segments[0];
    expect(summary?.observed_bytes).toBeGreaterThan(4096);
    expect(summary?.valid_prefix_bytes).toBe(summary?.observed_bytes);
    expect(summary?.file_sha256).toMatch(/^[0-9a-f]{64}$/);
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
    const { candidate, draft } = recoveryCommitFixture({ recovery_event_id: randomUUID(), now_ms: Date.now(), device, tasks: [task], inventories },
      previous, randomUUID(), randomUUID());
    expect(candidate.interrupted_task_ids).toEqual([]);
    expect(candidate.changes).toHaveLength(1);
    expect(candidate.changes[0]?.replacement.value).toMatchObject({ communication_generation: null,
      resources: { UV: { position: { knowledge: "unknown", candidate: { value: 500 } } } } });
    expect(replay.readDevice(device.entity_id)).toEqual(device);
    expect(await env.records()).toEqual(records);
    const path = "数据/recovered.ndjson", targetSegment = randomUUID(), created = await env.journal_files.createExclusive(path);
    if (created.status === FileStatus.Fault) throw new Error(created.error.message);
    try {
      const writer = new JournalWriter({ files: env.journal_files, handle: created.value, codec: createSimulationJournalCodec(),
        service_instance_id: randomUUID(), segment_id: targetSegment, initial_offset: 0, last_durable_boundary: previous,
        storage_epoch: 2, enable_simulation_commits: true, recovery_source: replay.recoverySource() });
      expect(writer.status().recovery_pending).toBe(true);
      expect(await writer.commit(draft)).toMatchObject({ status: "durable", receipt: { event_id: candidate.recovery_event_id, segment_id: targetSegment } });
      expect(writer.status().recovery_pending).toBe(false);
      expect(replay.readDevice(device.entity_id)).toEqual(device);
      expect(env.writer.readDevice(device.entity_id)).toEqual(device);
      expect(await readFile(join(env.runtime_directory, env.journal_path))).toEqual(original);
      const generation_id = randomUUID();
      publication.generation.previous_generation_id = publication.generation.generation_id;
      publication.generation.generation_id = generation_id;
      publication.generation.active_segment = { path, segment_id: targetSegment, first_record_seq: previous.record_seq + 1, prev_record_hash: previous.record_hash };
      publication.manifest.generation_id = generation_id;
      publication.manifest.generation_path = "journal/generations/recovered.json";
      publication.refresh();
      await writeFile(join(env.runtime_directory, publication.manifest.generation_path), publication.files[publication.manifest.generation_path]!, { flag: "wx" });
      await writeFile(join(env.runtime_directory, "journal/manifest.json"), publication.files["journal/manifest.json"]!);
      const recovered = new PublishedJournalReader(env.journal_files, 3);
      expect((await recovered.read()).status).toBe("verified_prefix");
      expect(recovered.status().last_verified_boundary?.record_seq).toBe(previous.record_seq + 1);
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
