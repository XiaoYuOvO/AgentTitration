import { describe, expect, it, vi } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { taskLogHttpFixture } from "../fixtures/task-log-http.js";

describe("管理诊断投影", () => {
  it("仅管理用途可读，认证或参数失败只记录固定路由和公开状态", async () => {
    const record = vi.fn();
    const env = await taskLogHttpFixture({ record, snapshot: () => ({ saved_at: "2026-11-27T00:00:00Z", revision: 0, dropped: 0,
      incidents: [], storage: null }) });
    try {
      const path = "/v1/diagnostics/incidents";
      expect((await env.server.inject({ method: "GET", url: path, headers: env.headers() })).statusCode).toBe(200);
      expect((await env.server.inject({ method: "GET", url: path, headers: env.headers(ClientPurpose.Mcp) })).statusCode).toBe(403);
      await env.server.inject({ method: "POST", url: "/v1/tasks?token=sensitive-query", headers: { authorization: "Bearer sensitive-header" },
        payload: { request_id: "sensitive-id", note: "sensitive-body" } });
      await env.server.inject({ method: "GET", url: "/sensitive-route/sensitive-value", headers: env.headers() });
      expect(record.mock.calls.map(c => c[0])).toEqual(expect.arrayContaining([
        expect.objectContaining({ route: "/v1/tasks", request_id: null }), expect.objectContaining({ route: null })]));
      expect(JSON.stringify(record.mock.calls)).not.toContain("sensitive");
    } finally { await env.close(); }
  });
});
