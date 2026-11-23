import { ClientPurpose } from "../../../contracts/src/common.js";
import { LabFileFormat } from "../../../contracts/src/lab-data-export.js";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { HttpMethod } from "../../src/infrastructure/client/http-client.js";
import { StartupStatus } from "../../../contracts/src/runtime.js";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, Server, ServerResponse } from "node:http";
import { join } from "node:path";
import { Type } from "@sinclair/typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Uuid } from "../../../contracts/src/common.js";
import { RuntimeIdentitySchema, ApiErrorSchema } from "../../../contracts/src/runtime.js";
import type { Discovery } from "../../../contracts/src/runtime.js";
import { AuthenticatedHttpClient } from "../../src/infrastructure/client/http-client.js";

const instance = "11111111-1111-4111-8111-111111111111";
const requestId = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
const sessionId = "33333333-3333-4333-8333-333333333333";
const identity = { canonical_path: "H:\\runtime", volume_id: "volume-1", directory_file_id: "123" };
const token = "a".repeat(43);
const serviceSchema = Type.Object({
  service_instance_id: Uuid,
  data: Type.Object({ runtime_identity: RuntimeIdentitySchema }, { additionalProperties: false }),
}, { additionalProperties: false });
const responseSchema = Type.Object({
  service_instance_id: Uuid,
  request_id: Uuid,
  data: Type.Object({ accepted: Type.Boolean() }, { additionalProperties: false }),
}, { additionalProperties: false });
const querySchema = Type.Object({
  service_instance_id: Uuid,
  data: Type.Object({ found: Type.Boolean() }, { additionalProperties: false }),
}, { additionalProperties: false });
let runtime: string;
let server: Server;
let discovery: Discovery;
let seen: { url: string; headers: IncomingHttpHeaders; body: string }[];
let handle: (url: string, response: ServerResponse) => void;
let timers: ReturnType<typeof setTimeout>[];

function json(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}
function service(response: ServerResponse): void {
  json(response, { service_instance_id: instance, data: { runtime_identity: identity } });
}
function accepted(response: ServerResponse): void {
  json(response, { service_instance_id: instance, request_id: requestId.toLowerCase(), data: { accepted: true } }, 202);
}
async function publish(value: Discovery = discovery): Promise<void> {
  await writeFile(join(runtime, "discovery", "service.json"), JSON.stringify(value));
}
function client() {
  return new AuthenticatedHttpClient({
    runtime_directory: runtime, discovery, expected_identity: identity,
    credential: { purpose: ClientPurpose.Mcp, token }, session_id: sessionId,
    service_schema: serviceSchema, read_service_identity: (value) => value.data.runtime_identity,
  });
}
function submit(timeout_ms = 1000) {
  return client().request({ method: HttpMethod.Post, path: "/tasks", body: { mock: true }, request_id: requestId, response_schema: responseSchema, timeout_ms });
}

beforeEach(async () => {
  runtime = await mkdtemp(join(import.meta.dirname, ".tmp-http-client-"));
  await mkdir(join(runtime, "discovery"));
  seen = [];
  timers = [];
  handle = (url, response) => { if (url === "/v1/service") service(response); else accepted(response); };
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => { chunks.push(chunk); });
    request.on("end", () => {
      const url = request.url ?? "";
      seen.push({ url, headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
      handle(url, response);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("测试服务器未绑定环回端口。");
  discovery = {
    schema_version: 1, service_instance_id: instance, host: "127.0.0.1", port: address.port,
    pid: 123, started_at: "2026-01-01T00:00:00Z", runtime_identity: identity,
    api_version: "v1", protocol_version: "AT1", startup_status: StartupStatus.Ready,
  };
  await publish();
});
afterEach(async () => {
  for (const timer of timers) clearTimeout(timer);
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => { server.close((error) => { if (error) reject(error); else resolve(); }); });
  await rm(runtime, { recursive: true, force: true });
});

describe("认证 HTTP 客户端", () => {
  it("先认证核对服务，再携带原请求标识提交一次", async () => {
    expect(await submit()).toMatchObject({ kind: "response", status: 202, correlation: { request_id: requestId, purpose: "mcp" } });
    expect(seen.map((item) => item.url)).toEqual(["/v1/service", "/v1/tasks"]);
    for (const item of seen) {
      expect(item.headers["authorization"]).toBe(`Bearer ${token}`);
      expect(item.headers["x-at-session-id"]).toBe(sessionId);
      expect(item.url).not.toContain(token);
    }
    expect(JSON.parse(seen[1]?.body ?? "null")).toEqual({ mock: true, request_id: requestId, service_instance_id: instance });
  });

  it.each([[4, "INVALID_RESPONSE"], [3, "RESPONSE_TOO_LARGE"]])("下载按登记的 %i 字节核对长度和摘要", async (length, code) => {
    handle = (url, res) => { if (url === "/v1/service") service(res); else res.end("data"); };
    const receipt = { schema_version: 1 as const, format: LabFileFormat.Json as const, export_id: requestId, scope: [LabDataSchemaName.Drugs as const],
      data_identity: identity, byte_length: Number(length), sha256: "0".repeat(64) };
    await expect(client().downloadExport(receipt, async () => {}, AbortSignal.timeout(1000))).rejects.toMatchObject({ code });
    expect(seen.map(item => item.url)).toEqual(["/v1/service", "/v1/lab-data/exports/" + requestId]);
  });

  it("在等待身份核验前固定请求内容", async () => {
    const body = { mock: true };
    const pending = client().request({ method: HttpMethod.Post, path: "/tasks", body, request_id: requestId, response_schema: responseSchema, timeout_ms: 1000 });
    body.mock = false;
    expect(await pending).toMatchObject({ kind: "response", status: 202 });
    expect(JSON.parse(seen[1]?.body ?? "null")).toMatchObject({ mock: true });
  });

  it("超限请求在认证和提交前被拒绝", async () => {
    const result = await client().request({ method: HttpMethod.Post, path: "/tasks", body: { text: "x".repeat(1024 * 1024) }, request_id: requestId, response_schema: responseSchema, timeout_ms: 1000 });
    expect(result).toMatchObject({ kind: "failure", code: "REQUEST_TOO_LARGE", write_outcome: "not_sent" });
    expect(seen).toHaveLength(0);
  });

  it.each(["instance", "port", "directory"])("发现%s变化时保持原绑定并停止提交", async (change) => {
    const boundClient = client();
    const changed = structuredClone(discovery);
    if (change === "instance") changed.service_instance_id = sessionId;
    if (change === "port") changed.port = discovery.port === 65535 ? 65534 : discovery.port + 1;
    if (change === "directory") changed.runtime_identity.directory_file_id = "other";
    await publish(changed);
    expect(await boundClient.request({ method: HttpMethod.Post, path: "/tasks", body: {}, request_id: requestId, response_schema: responseSchema, timeout_ms: 1000 }))
      .toMatchObject({ kind: "failure", code: change === "directory" ? "DIRECTORY_MISMATCH" : "DISCOVERY_CHANGED", write_outcome: "not_sent", correlation: { request_id: requestId } });
    expect(seen).toHaveLength(0);
  });

  it.each(["instance", "directory"])("认证服务%s不匹配时不发送业务请求", async (change) => {
    handle = (_url, response) => json(response, {
      service_instance_id: change === "instance" ? sessionId : instance,
      data: { runtime_identity: { ...identity, directory_file_id: change === "directory" ? "other" : identity.directory_file_id } },
    });
    expect(await submit()).toMatchObject({ kind: "failure", code: change === "instance" ? "INSTANCE_MISMATCH" : "DIRECTORY_MISMATCH", write_outcome: "not_sent" });
    expect(seen.map((item) => item.url)).toEqual(["/v1/service"]);
  });

  it("认证失败后不读取其他用途凭据", async () => {
    handle = (_url, response) => json(response, { error: "AUTH_INVALID" }, 401);
    expect(await submit()).toMatchObject({ kind: "failure", code: "SERVICE_REJECTED", status: 401, write_outcome: "not_sent" });
    expect(seen).toHaveLength(1);
  });

  it("写请求超时后保留原标识和未知结果，不重投", async () => {
    handle = (url, response) => { if (url === "/v1/service") service(response); };
    const result = await submit(100);
    expect(result).toMatchObject({ kind: "failure", code: "TIMEOUT", write_outcome: "uncertain", correlation: { request_id: requestId, service_instance_id: instance } });
    expect(seen.filter((item) => item.url === "/v1/tasks")).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it("身份核验超时后不发送业务请求", async () => {
    handle = () => {};
    expect(await submit(100)).toMatchObject({ kind: "failure", code: "TIMEOUT", write_outcome: "not_sent", correlation: { request_id: requestId } });
    expect(seen.map((item) => item.url)).toEqual(["/v1/service"]);
  });

  it("收到响应头后仍限制响应体等待", async () => {
    handle = (url, response) => {
      if (url === "/v1/service") service(response);
      else { response.writeHead(202, { "content-type": "application/json" }); response.write("{"); }
    };
    expect(await submit(100)).toMatchObject({ kind: "failure", code: "TIMEOUT", write_outcome: "uncertain" });
    expect(seen).toHaveLength(2);
  });

  it("服务核验和响应体共用总截止时间", async () => {
    handle = (url, response) => {
      timers.push(setTimeout(() => { if (url === "/v1/service") service(response); else accepted(response); }, 200));
    };
    expect(await submit(300)).toMatchObject({ kind: "failure", code: "TIMEOUT", write_outcome: "uncertain" });
    expect(seen).toHaveLength(2);
  });

  it.each(["extra", "nested-extra", "wrong-type", "instance", "request", "invalid-json", "oversized"])("拒绝无效响应：%s", async (change) => {
    handle = (url, response) => {
      if (url === "/v1/service") { service(response); return; }
      if (change === "invalid-json") { response.end("{"); return; }
      if (change === "oversized") { response.end(" ".repeat(1024 * 1024 + 1)); return; }
      json(response, {
        service_instance_id: change === "instance" ? sessionId : instance,
        request_id: change === "request" ? sessionId : requestId.toLowerCase(),
        data: { accepted: change === "wrong-type" ? "true" : true, ...(change === "nested-extra" ? { extra: true } : {}) },
        ...(change === "extra" ? { extra: true } : {}),
      }, 202);
    };
    const expected = change === "instance" ? "INSTANCE_MISMATCH" : change === "request" ? "REQUEST_ID_MISMATCH" : change === "oversized" ? "RESPONSE_TOO_LARGE" : "INVALID_RESPONSE";
    expect(await submit()).toMatchObject({ kind: "failure", code: expected, write_outcome: "uncertain" });
    expect(seen).toHaveLength(2);
  });

  it("读取原请求状态时返回调用方闭合 Schema 校验过的响应", async () => {
    handle = (url, response) => {
      if (url === "/v1/service") service(response);
      else json(response, { service_instance_id: instance, data: { found: false } }, 404);
    };
    const result = await client().request({ method: HttpMethod.Get, path: `/requests/mcp/${requestId}`, response_schema: querySchema, timeout_ms: 1000 });
    expect(result).toMatchObject({ kind: "response", status: 404, value: { data: { found: false } } });
    expect(seen).toHaveLength(2);
  });

  it("扩展服务错误码仍作为业务响应返回", async () => {
    handle = (url, response) => {
      if (url === "/v1/service") service(response);
      else json(response, { service_instance_id: instance, error: { code: "EXTENSION_ERROR", message: "扩展错误。", details: null } }, 409);
    };
    const schema = Type.Object({ service_instance_id: Uuid, error: ApiErrorSchema }, { additionalProperties: false });
    expect(await client().request({ method: HttpMethod.Get, path: "/tasks/example", response_schema: schema, timeout_ms: 1000 }))
      .toMatchObject({ kind: "response", status: 409, value: { error: { code: "EXTENSION_ERROR" } } });
  });

  it("预览通过认证和身份核验，但不生成写请求字段", async () => {
    handle = (url, response) => {
      if (url === "/v1/service") service(response);
      else json(response, { service_instance_id: instance, data: { found: true } });
    };
    expect(await client().request({ method: HttpMethod.Post, path: "/plans/preview", body: {}, response_schema: querySchema, timeout_ms: 1000 }))
      .toMatchObject({ kind: "response", status: 200, correlation: { request_id: null } });
    expect(JSON.parse(seen[1]?.body ?? "null")).toEqual({});
  });

  it("拒绝自动跟随重定向，令牌只发送给发现地址", async () => {
    handle = (url, response) => {
      if (url === "/v1/service") service(response);
      else { response.writeHead(307, { location: "http://example.com/tasks" }); response.end("{}"); }
    };
    expect(await submit()).toMatchObject({ kind: "failure", code: "INVALID_RESPONSE", status: 307 });
    expect(seen).toHaveLength(2);
  });

  it("拒绝开放响应 Schema、越界路径和缺失写请求标识", async () => {
    const connected = client();
    await expect(connected.request({ method: HttpMethod.Get, path: "/tasks", response_schema: Type.Object({ service_instance_id: Uuid }), timeout_ms: 1000 })).rejects.toThrow("关闭额外字段");
    await expect(connected.request({ method: HttpMethod.Get, path: "/../../outside", response_schema: querySchema, timeout_ms: 1000 })).rejects.toThrow("/v1");
    await expect(connected.request({ method: HttpMethod.Post, path: "/tasks", body: {}, response_schema: responseSchema, timeout_ms: 1000 })).rejects.toThrow("原请求标识");
    await expect(connected.request({ method: HttpMethod.Post, path: "/tasks", body: { service_instance_id: sessionId }, request_id: requestId, response_schema: responseSchema, timeout_ms: 1000 })).rejects.toThrow("绑定实例");
    expect(seen).toHaveLength(0);
  });
});
