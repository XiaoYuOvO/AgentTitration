import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createValidator } from "../../contracts/src/validation.js";
import { ExecuteMovesSchema, ExecutionStatusSchema, McpDetail, McpToolName } from "../src/mcp/schemas.js";
import { createMcpServer } from "../src/mcp/server.js";

import { createLocalServiceClient } from "../../shared-service/src/infrastructure/client/local-service-client.js";

vi.mock("../../shared-service/src/infrastructure/client/local-service-client.js", async importOriginal => {
  const original = await importOriginal<typeof import("../../shared-service/src/infrastructure/client/local-service-client.js")>();
  return { ...original, createLocalServiceClient: vi.fn(async () => ({
    service_instance_id: "11111111-1111-4111-8111-111111111111",
    client: { request: vi.fn(async ({ path }: { path: string }) => ({
      kind: "response", status: 200, ...(path === "/service" ? { value: { data: {
        device_mode: "pico_field", capabilities: { task_submit: true, supported_actions: ["wait"] },
      } } } : { data: {} }),
    })) },
  })) };
});
describe("MCP 工具发现与输入边界", () => {
  const clients: Client[] = [];
  afterEach(async () => { await Promise.all(clients.splice(0).map(client => client.close())); });
  async function connect(planning = false, all = false) {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer("unused-runtime", planning, all), client = new Client({ name: "test-client", version: "1" }, { listChanged: { tools: { onChanged: () => {} } } });
    clients.push(client);
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return client;
  }
  it("统一会话按目的公布能力，各会话独立且全量对照使用同一工具", async () => {
    const client = await connect(true);
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name)).toEqual([
      "get_planning_resources", "experiment_plan", "query_experiment_plans", "get_experiment_capabilities",
    ]);
    expect(JSON.stringify(tools)).not.toMatch(/service_instance_id|request_id|device_state_version/);
    const other = await connect(true), full = await connect(true, true);
    const hidden = await client.callTool({ name: "run_experiment_draft", arguments: {} });
    expect(hidden.content).toEqual([{ type: "text", text: expect.stringContaining("UNKNOWN_TOOL") }]);
    const discover = () => client.callTool({ name: "get_experiment_capabilities", arguments: { area: "execution" } });
    expect(JSON.parse(((await discover()).content as { text: string }[])[0]!.text))
      .toMatchObject({ device_mode: "pico_field", task_submit: true, supported_actions: ["wait"] });
    await discover();
    expect((await client.listTools()).tools.map(t => t.name)).toEqual([...tools.map(t => t.name), "preflight_experiment_draft", "run_experiment_draft", "analyze_experiment_run"]);
    expect((await other.listTools()).tools).toEqual(tools);
    expect((await full.listTools()).tools).toEqual(expect.arrayContaining((await client.listTools()).tools));
    await client.callTool({ name: "get_experiment_capabilities", arguments: { area: "resources" } });
    expect((await client.listTools()).tools.some(t => t.name === "edit_lab_data")).toBe(false);
    await client.callTool({ name: "get_experiment_capabilities", arguments: { area: "resources", tool: "edit_lab_data" } });
    expect((await client.listTools()).tools.some(t => t.name === "edit_lab_data")).toBe(true);
    const result = await client.callTool({ name: McpToolName.ExecuteMoves, arguments: {} });
    expect(result).toMatchObject({ isError: true, content: [{ type: "text", text: expect.stringContaining("UNKNOWN_TOOL") }] });
  });
  it("公布已接入工具和可直接校验的参数 Schema", async () => {
    const client = await connect(), { tools } = await client.listTools();
    expect(tools.map(tool => tool.name)).toEqual(Object.values(McpToolName));
    expect(tools.every(tool => tool.inputSchema.additionalProperties === false)).toBe(true);
    const reconciliation = tools.find(tool => tool.name === McpToolName.SubmitDeviceReconciliation);
    expect(JSON.stringify(reconciliation?.inputSchema)).not.toContain('"items":[');
    const bytes = Buffer.byteLength(JSON.stringify(tools));
    console.info(`MCP首批工具上下文：${tools.length}个工具，UTF-8 ${bytes}字节。`);
    const validate = createValidator(ExecuteMovesSchema);
    expect(validate({ move_list: [{ action: "wait", seconds: 1 }] }).valid).toBe(true);
    expect(validate({ move_list: [{ action: "wait", seconds: 1 }], confirm: true }).valid).toBe(false);
    const validateStatus = createValidator(ExecutionStatusSchema), task_id = "11111111-1111-4111-8111-111111111111";
    expect(validateStatus({ task_id }).valid).toBe(true);
    expect(validateStatus({ task_id, detail: McpDetail.Logs, limit: 1 }).valid).toBe(true);
  });
  it.each([{ endpoint_event_id: "44444444-4444-4444-8444-444444444444" },
    { action_id: "44444444-4444-4444-8444-444444444444", authorization_source: "现场操作员" }])("余液处置随恢复工具的请求转交服务 %j", async identity => {
    const client = await connect(), task_id = "22222222-2222-4222-8222-222222222222", pause_id = "33333333-3333-4333-8333-333333333333";
    const residue_disposition = { ...identity, expected_device_state_version: 12,
      syringe_volume_ml: 0, syringe_position_steps: 0, note: "已现场清空" };
    const body = { expected_task_version: 3, expected_plan_revision: 1, pause_id, residue_disposition };
    const result = await client.callTool({ name: McpToolName.ResumeExecution,
      arguments: { task_id, service_instance_id: "11111111-1111-4111-8111-111111111111", ...body } });
    expect(result.isError).toBeFalsy();
    const connected = await vi.mocked(createLocalServiceClient).mock.results.at(-1)?.value;
    expect(connected?.client.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: "POST", path: `/tasks/${task_id}/resume`, body }));
  });
  it.each([[McpDetail.VisionResults, "vision-results"], [McpDetail.Artifacts, "artifacts"]] as const)("按任务读取 %s 并转交分页参数", async (detail, path) => {
    const client = await connect(), task_id = "22222222-2222-4222-8222-222222222222";
    const result = await client.callTool({ name: McpToolName.GetExecutionStatus, arguments: { task_id, detail, limit: 1, cursor: "opaque" } });
    expect(result.isError).toBeFalsy();
    const connected = await vi.mocked(createLocalServiceClient).mock.results.at(-1)?.value;
    expect(connected?.client.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: "GET", path: `/tasks/${task_id}/${path}?limit=1&cursor=opaque` }));
  });
  it.each([
    { detail: McpDetail.VisionResults, wait_timeout_ms: 0 },
    { detail: McpDetail.Logs, wait_timeout_ms: 0 },
    { detail: McpDetail.Status, limit: 1 },
    { detail: McpDetail.Logs, limit: "1" },
    { cursor: "opaque" },
  ])("状态与日志详情保持闭合参数：%j", async input => {
    const client = await connect(), result = await client.callTool({ name: McpToolName.GetExecutionStatus,
      arguments: { task_id: "11111111-1111-4111-8111-111111111111", ...input } });
    expect(result).toMatchObject({ isError: true, content: [{ type: "text", text: expect.stringContaining("INVALID_ARGUMENTS") }] });
  });
  it("参数错误返回单个JSON文本和isError，调用前拒绝未知字段", async () => {
    const client = await connect();
    const result = await client.callTool({ name: McpToolName.ExecuteMoves, arguments: { move_list: [], extra: true } });
    expect(result).toMatchObject({ isError: true, content: [{ type: "text" }] });
    expect(result).not.toHaveProperty("structuredContent");
    const content = result.content;
    if (!Array.isArray(content) || content[0]?.type !== "text" || typeof content[0].text !== "string") throw new Error("工具缺少文本结果。");
    expect(JSON.parse(content[0].text)).toMatchObject({ error: { code: "INVALID_ARGUMENTS" } });
    expect(content).toHaveLength(1);
  });
});
