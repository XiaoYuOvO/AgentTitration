import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PlanPreviewResponseSchema, RequestResponseSchema, ServiceResponseSchema, TaskResponseSchema, ApiWriteResponseSchema } from "../../../contracts/src/service-http.js";
import { createHttpCliRuntime } from "../fixtures/http-cli-runtime.js";
import type { HttpCliRuntime } from "../fixtures/http-cli-runtime.js";

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("真实HTTP与CLI模拟UV调用", () => {
  let runtime: HttpCliRuntime | undefined;
  beforeEach(async () => { runtime = await createHttpCliRuntime(); }, 30_000);
  afterEach(async () => { await runtime?.close(); }, 30_000);
  const current = () => { if (!runtime) throw new Error("服务夹具缺失。"); return runtime; };
  const businessHashes = async (env: HttpCliRuntime) => (await env.records())
    .filter((item) => !["send_intent", "protocol_registered", "device_observation"].includes(item.event_type)).map((item) => item.record_hash);

  it("CLI预览不写入，异步受理后可查询运动，最终返回500步结算", async () => {
    const env = current(), request_id = randomUUID();
    const service = await env.cli(["service", "status"], ServiceResponseSchema);
    expect(service).toMatchObject({ status: 200, value: { service_instance_id: env.service_instance_id,
      data: { device_mode: "simulated", hardware_verified: false, device_ready: true } } });
    const before = await businessHashes(env);
    const preview = await env.cli(["task", "preview", "--plan", env.plan_file], PlanPreviewResponseSchema);
    expect(preview).toMatchObject({ status: 200, value: { data: { liquid_actions: [{ action: "uv", total_steps: "500" }] } } });
    expect(await businessHashes(env)).toEqual(before);
    expect(env.native_operations).toEqual([]);

    const submitted = await env.cli(["task", "submit", "--plan", env.plan_file, "--confirm",
      "--service-instance-id", env.service_instance_id, "--request-id", request_id], ApiWriteResponseSchema);
    expect(submitted).toMatchObject({ status: 202, value: { request_id, request_registered: true,
      data: { status: "succeeded", result: { status: "accepted", mock: true, task_version: 1 } } } });
    const task_id = submitted.value.data?.task_id;
    if (typeof task_id !== "string") throw new Error("CLI未返回任务身份。");
    await env.motion_started;
    const during = await env.http("GET", `tasks/${task_id}`, undefined, ClientPurpose.Management, TaskResponseSchema);
    expect(during).toMatchObject({ status: 200, value: { data: { status: "running", execution_blocked: null,
      budgets: [{ used_steps: "0", reserved_steps: "500" }] } } });
    await env.application.drain();
    const finished = await env.cli(["task", "status", "--task-id", task_id], TaskResponseSchema);
    expect(finished).toMatchObject({ status: 200, value: { data: { task_id, status: "succeeded", inflight_unit: null,
      progress: { confirmed_steps: "500", completed: true }, budgets: [{ used_steps: "500", reserved_steps: "0" }] } } });
    expect(env.writer.readInventory(env.source_id)?.value.remaining).toEqual({ numerator: "99991250", denominator: "1" });
    expect(env.native_operations).toEqual(["PMOVE"]);
    expect((await env.records()).filter((record) => record.event_type === JournalEventType.TaskAccepted)).toHaveLength(1);
  }, 30_000);

  it("真实HTTP认证及实例前置检查先于登记，同请求复用原结果且跨用途共享实验名额", async () => {
    const env = current(), request_id = randomUUID();
    const body = { ...env.plan, confirm: true, mock: true, request_id, service_instance_id: env.service_instance_id };
    const before = await businessHashes(env);
    expect(await env.http("POST", "tasks", body, null, ApiWriteResponseSchema)).toMatchObject({
      status: 401, value: { request_registered: false, error: { code: "AUTH_REQUIRED" } } });
    expect(await env.http("POST", "tasks", { ...body, service_instance_id: randomUUID() }, ClientPurpose.Management, ApiWriteResponseSchema))
      .toMatchObject({ status: 409, value: { request_id, request_registered: false, error: { code: "INSTANCE_MISMATCH" } } });
    expect(await businessHashes(env)).toEqual(before);
    const first = await env.http("POST", "tasks", body, ClientPurpose.Management, ApiWriteResponseSchema);
    expect(first.status).toBe(202);
    const task_id = first.value.data?.task_id;
    if (typeof task_id !== "string") throw new Error("HTTP未返回任务身份。");
    await env.motion_started;
    const duplicate = await env.http("POST", "tasks", { move_list: env.plan.move_list, confirm: true,
      service_instance_id: env.service_instance_id, request_id }, ClientPurpose.Management, ApiWriteResponseSchema);
    expect(duplicate.status).toBe(202);
    expect(duplicate.value.data).toEqual(first.value.data);
    expect(await env.http("POST", "tasks", { ...body, move_list: [{ action: ActionType.Uv, volume_ml: 0.01 }] }, ClientPurpose.Management, ApiWriteResponseSchema))
      .toMatchObject({ status: 409, value: { request_registered: false, error: { code: "REQUEST_CONFLICT" } } });
    expect(await env.http("POST", "tasks", { ...body, request_id: randomUUID() }, ClientPurpose.Mcp, ApiWriteResponseSchema))
      .toMatchObject({ status: 409, value: { request_registered: false, error: { code: "EXPERIMENT_BUSY" } } });
    expect(await env.http("POST", "tasks", { ...body, request_id: randomUUID() }, ClientPurpose.Vision, ApiWriteResponseSchema))
      .toMatchObject({ status: 403, value: { request_registered: false, error: { code: "PERMISSION_DENIED" } } });
    await env.application.drain();
    const record = await env.cli(["request", "status", "--purpose", "management", "--request-id", request_id], RequestResponseSchema);
    expect(record).toMatchObject({ status: 200, value: { data: first.value.data } });
    expect(env.native_operations).toEqual(["PMOVE"]);
    expect((await env.records()).filter((item) => item.event_type === JournalEventType.TaskAccepted)).toHaveLength(1);
  }, 30_000);
});
