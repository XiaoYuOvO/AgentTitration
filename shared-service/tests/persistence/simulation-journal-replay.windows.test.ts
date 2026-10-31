import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { TaskSubmitResponseSchema } from "../../../contracts/src/service-http.js";
import { PublicationReadStatus } from "../../src/infrastructure/persistence/publication-types.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { createJournalPublication } from "../fixtures/journal-publication.js";
import { createHttpCliRuntime } from "../fixtures/http-cli-runtime.js";
import type { HttpCliRuntime } from "../fixtures/http-cli-runtime.js";

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("真实文件日志的模拟业务重放", () => {
  let runtime: HttpCliRuntime | undefined;
  afterEach(async () => { await runtime?.close(); }, 30000);
  it("从文件Worker日志重建500步结算，不追加记录或重发设备操作", async () => {
    const env = await createHttpCliRuntime();
    runtime = env;
    const submitted = await env.http("POST", "tasks", { ...env.plan, mock: true, confirm: true,
      request_id: randomUUID(), service_instance_id: env.service_instance_id }, ClientPurpose.Management, TaskSubmitResponseSchema);
    const task_id = submitted.value.data?.task_id;
    if (typeof task_id !== "string") throw new Error("受理未返回任务身份。");
    await env.application.drain();
    const records = await env.records(), segment = records[0]?.segment_id;
    if (!segment) throw new Error("文件日志缺少段身份。");
    const publication = createJournalPublication(segment, env.journal_path);
    for (const [path, bytes] of Object.entries(publication.files)) {
      const target = join(env.runtime_directory, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: "wx" });
    }
    const operations = [...env.native_operations], replay = new PublishedJournalReader(env.journal_files, 2);
    const result = await replay.read();
    if (result.status !== PublicationReadStatus.VerifiedPrefix) throw new Error(JSON.stringify(result.error));
    const summary = result.segments.at(-1);
    expect(summary?.observed_bytes).toBeGreaterThan(4096);
    expect(summary?.valid_prefix_bytes).toBe(summary?.observed_bytes);
    expect(summary?.file_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(replay.readTask(task_id)).toEqual(env.writer.readTask(task_id));
    expect(replay.readTask(task_id)?.value).toMatchObject({ status: "succeeded", progress: { confirmed_steps: "500" },
      budgets: [{ used_steps: "500", reserved_steps: "0" }] });
    expect(replay.readInventory(env.source_id)).toEqual(env.writer.readInventory(env.source_id));
    const last = records.at(-1);
    expect(replay.status()).toMatchObject({ finished: true,
      last_verified_boundary: { storage_epoch: 2 }, error: null });
    expect(replay.status().last_verified_boundary?.record_seq).toBeGreaterThanOrEqual(last?.record_seq ?? 0);
    expect(env.native_operations).toEqual(operations);
    const business = records.filter(record => ["task_accepted", "effect_committed"].includes(record.event_type));
    expect((await env.records()).filter(record => ["task_accepted", "effect_committed"].includes(record.event_type))).toEqual(business);
  }, 40000);
});
