import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createValidator } from "../../contracts/src/validation.js";
import { ExecuteMovesSchema, ExecutionStatusSchema, McpDetail, McpToolName } from "../src/mcp/schemas.js";
import { createMcpServer } from "../src/mcp/server.js";

describe("MCP 工具发现与输入边界", () => {
  const clients: Client[] = [];
  afterEach(async () => { await Promise.all(clients.splice(0).map(client => client.close())); });
  async function connect() {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer("unused-runtime"), client = new Client({ name: "test-client", version: "1" });
    clients.push(client);
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return client;
  }
  it("只公布4个已接入工具，Schema可直接校验，记录首轮工具上下文", async () => {
    const client = await connect(), { tools } = await client.listTools();
    expect(tools.map(tool => tool.name)).toEqual(Object.values(McpToolName));
    expect(tools.every(tool => tool.inputSchema.additionalProperties === false)).toBe(true);
    const bytes = Buffer.byteLength(JSON.stringify(tools));
    console.info(`MCP首批工具上下文：${tools.length}个工具，UTF-8 ${bytes}字节。`);
    const validate = createValidator(ExecuteMovesSchema);
    expect(validate({ move_list: [{ action: "wait", seconds: 1 }] }).valid).toBe(true);
    expect(validate({ move_list: [{ action: "wait", seconds: 1 }], confirm: true }).valid).toBe(false);
    const validateStatus = createValidator(ExecutionStatusSchema), task_id = "11111111-1111-4111-8111-111111111111";
    expect(validateStatus({ task_id }).valid).toBe(true);
    expect(validateStatus({ task_id, detail: McpDetail.Logs, limit: 1 }).valid).toBe(true);
  });
  it.each([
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
