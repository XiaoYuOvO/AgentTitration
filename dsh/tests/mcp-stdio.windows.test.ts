import { JournalEventType } from "../../contracts/src/journal-schema.js";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Static, TObject } from "@sinclair/typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ActionType } from "../../contracts/src/plan.js";
import { RequestResponseSchema, TaskResponseSchema, ApiWriteResponseSchema } from "../../contracts/src/service-http.js";
import { createValidator } from "../../contracts/src/validation.js";
import { createHttpCliRuntime } from "../../shared-service/tests/fixtures/http-cli-runtime.js";
import type { HttpCliRuntime } from "../../shared-service/tests/fixtures/http-cli-runtime.js";
import { McpToolName } from "../src/mcp/schemas.js";

const entry = fileURLToPath(new URL("../../dist/dsh/src/mcp/stdio.js", import.meta.url));
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function envelope<S extends TObject>(body: Record<string, unknown>, schema: S): Static<S> {
  const checked = createValidator(schema)(body["value"]);
  if (!checked.valid) throw new Error("工具结果未通过公共响应Schema。");
  return checked.value;
}
async function call(client: Client, name: McpToolName, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  expect(result).not.toHaveProperty("structuredContent");
  const contents = result.content;
  if (!Array.isArray(contents) || contents.length !== 1 || contents[0]?.type !== "text" || typeof contents[0].text !== "string") throw new Error("工具文本结果无效。");
  const body: unknown = JSON.parse(contents[0].text);
  if (!object(body)) throw new Error("工具未返回JSON对象。");
  return { result, body };
}

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("真实 MCP stdio、HTTP 与模拟 UV", () => {
  let runtime: HttpCliRuntime | undefined;
  const clients: Client[] = [];
  const current = () => { if (!runtime) throw new Error("服务夹具缺失。"); return runtime; };
  beforeEach(async () => { runtime = await createHttpCliRuntime(); }, 30000);
  afterEach(async () => { await Promise.all(clients.splice(0).map(client => client.close())); await runtime?.close(); }, 30000);
  async function connect() {
    const transport = new StdioClientTransport({ command: process.execPath, args: [entry, "--runtime", current().runtime_directory], stderr: "inherit" });
    const client = new Client({ name: "stdio-acceptance", version: "1" });
    clients.push(client);
    await client.connect(transport);
    return client;
  }
  it("预览零业务写入，默认同步500步结算，生成请求标识可按MCP用途查询", async () => {
    const env = current(), client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name).sort()).toEqual(Object.values(McpToolName).sort());
    expect((await call(client, McpToolName.GetLabDiagnostics, {})).body).toMatchObject({ correlation: { purpose: "mcp" },
      value: { service_instance_id: env.service_instance_id, data: { hardware_verified: false } } });
    const business = async () => (await env.records()).filter(record => ["task_accepted", "effect_committed"].includes(record.event_type));
    const before = await business();
    expect((await call(client, McpToolName.ExecuteMoves, env.plan)).body).toMatchObject({ return_reason: "preview", correlation: { request_id: null } });
    expect(await business()).toEqual(before);
    const invalid = await call(client, McpToolName.ExecuteMoves, { ...env.plan, confirm: true, service_instance_id: randomUUID() });
    expect(invalid.result.isError).toBe(true);
    expect(invalid.body).toMatchObject({ error: { code: "INSTANCE_MISMATCH" }, request_id: expect.any(String) });
    const done = await call(client, McpToolName.ExecuteMoves, { ...env.plan, confirm: true, service_instance_id: env.service_instance_id });
    expect(done.result.isError).toBe(false);
    expect(done.body).toMatchObject({ return_reason: "terminal", fresh: true, value: { data: { status: "succeeded",
      progress: { confirmed_steps: "500" }, budgets: [{ used_steps: "500", reserved_steps: "0" }] } } });
    const request_id = done.body["request_id"];
    if (typeof request_id !== "string") throw new Error("请求标识缺失。");
    const requested = await call(client, McpToolName.GetRequestStatus, { request_id });
    expect(envelope(requested.body, RequestResponseSchema)).toMatchObject({ data: { purpose: "mcp", request_id, status: "succeeded" } });
    expect(env.native_operations).toEqual(["PMOVE"]);
    expect((await env.records()).filter(record => record.event_type === JournalEventType.TaskAccepted)).toHaveLength(1);
  }, 40000);
  it("等待超时和stdio退出保留运行任务，新会话可取得终态并完成等待计划", async () => {
    const env = current(), client = await connect(), request_id = randomUUID();
    const accepted = await call(client, McpToolName.ExecuteMoves, { ...env.plan, confirm: true, async_exec: true,
      service_instance_id: env.service_instance_id, request_id });
    const task_id = envelope(accepted.body, ApiWriteResponseSchema).data?.task_id;
    if (typeof task_id !== "string") throw new Error("任务标识缺失。");
    await env.motion_started;
    const timed = await call(client, McpToolName.GetExecutionStatus, { task_id, wait_timeout_ms: 100 });
    expect(timed.body).toMatchObject({ return_reason: "wait_timeout", fresh: false, value: { data: { task_id, status: "running" } } });
    await client.close();
    clients.splice(clients.indexOf(client), 1);
    await env.application.drain();
    const next = await connect();
    const finished = await call(next, McpToolName.GetExecutionStatus, { task_id });
    expect(envelope(finished.body, TaskResponseSchema)).toMatchObject({ data: { task_id, status: "succeeded" } });
    const waited = await call(next, McpToolName.ExecuteMoves, { move_list: [{ action: ActionType.Wait, seconds: 0.01 }],
      confirm: true, service_instance_id: env.service_instance_id });
    expect(waited.body).toMatchObject({ return_reason: "terminal", value: { data: { status: "succeeded" } } });
    expect((await env.records()).filter(record => record.event_type === JournalEventType.TaskAccepted)).toHaveLength(2);
  }, 40000);
});
