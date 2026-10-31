import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { TaskSubmitResponseSchema } from "../../../contracts/src/service-http.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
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
    const operations = [...env.native_operations], replay = new SimulationJournalReplay(2);
    for (const record of records) replay.consumeLine(Buffer.from(`${canonicalJson(record)}\n`), segment);
    expect(replay.readTask(task_id)).toEqual(env.writer.readTask(task_id));
    expect(replay.readTask(task_id)?.value).toMatchObject({ status: "succeeded", progress: { confirmed_steps: "500" },
      budgets: [{ used_steps: "500", reserved_steps: "0" }] });
    expect(replay.readInventory(env.source_id)).toEqual(env.writer.readInventory(env.source_id));
    const last = records.at(-1);
    expect(replay.status()).toMatchObject({ status: "verified_prefix", last_verified_boundary: {
      record_seq: last?.record_seq, record_hash: last?.record_hash, storage_epoch: 2 }, error: null });
    expect(env.native_operations).toEqual(operations);
    const business = records.filter(record => ["task_accepted", "effect_committed"].includes(record.event_type));
    expect((await env.records()).filter(record => ["task_accepted", "effect_committed"].includes(record.event_type))).toEqual(business);
  }, 40000);
});
