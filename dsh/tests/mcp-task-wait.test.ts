import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientPurpose } from "../../contracts/src/common.js";
import { StartupStatus } from "../../contracts/src/runtime.js";
import { ServiceResponseSchema } from "../../contracts/src/service-http.js";
import { TaskStatus } from "../../contracts/src/task-state.js";
import { AuthenticatedHttpClient, ClientFailureCode, ClientResultKind } from "../../shared-service/src/infrastructure/client/http-client.js";
import { createActionContext } from "../../shared-service/tests/fixtures/action-context.js";
import { waitForTask } from "../src/mcp/task-wait.js";

const instance = "11111111-1111-4111-8111-111111111111";
const identity = { canonical_path: "H:\\runtime", volume_id: "volume-1", directory_file_id: "123" };
const correlation = { purpose: ClientPurpose.Mcp, session_id: instance, service_instance_id: instance, request_id: null };
function connection() {
  const client = new AuthenticatedHttpClient({ runtime_directory: identity.canonical_path, expected_identity: identity,
    discovery: { schema_version: 1, service_instance_id: instance, host: "127.0.0.1", port: 1234, pid: 1,
      started_at: "2026-01-01T00:00:00Z", runtime_identity: identity, api_version: "v1", protocol_version: "AT1", startup_status: StartupStatus.Ready },
    credential: { purpose: ClientPurpose.Mcp, token: "a".repeat(43) }, session_id: instance, service_schema: ServiceResponseSchema,
    read_service_identity: response => { if (!response.data) throw new Error("服务身份缺失。"); return response.data.runtime_identity; } });
  return { client, service_instance_id: instance };
}
function running() {
  const task = createActionContext().task.value;
  return { kind: ClientResultKind.Response as const, status: 200, correlation,
    value: { service_instance_id: instance, data: { ...task, status: TaskStatus.Running, allowed_operations: [], execution_blocked: null } } };
}
function timeout() {
  return { kind: ClientResultKind.Failure as const, status: null, code: ClientFailureCode.Timeout, correlation, write_outcome: null };
}
describe("MCP 等待截止点与最后快照", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("首次查询耗尽总期限时返回wait_timeout并保留已知任务身份", async () => {
    const current = connection();
    vi.spyOn(current.client, "request").mockResolvedValue(timeout());
    const result = await waitForTask(current, instance, 50, new AbortController().signal);
    expect(result).toMatchObject({ task_id: instance, return_reason: "wait_timeout", fresh: false });
  });
  it("最后查询耗尽剩余期限时保留running快照，不报告连接失败", async () => {
    vi.useFakeTimers();
    const current = connection(), first = running();
    vi.spyOn(current.client, "request").mockResolvedValueOnce(first).mockResolvedValue(timeout());
    const pending = waitForTask(current, instance, 250, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(100);
    const result = await pending;
    expect(result).toMatchObject({ value: first.value, return_reason: "wait_timeout", fresh: false });
    expect(result).not.toHaveProperty("connection_error");
  });
  it("HTTP授权失败保留最后任务快照，错误单独返回", async () => {
    vi.useFakeTimers();
    const current = connection(), first = running();
    const denied = { kind: ClientResultKind.Response as const, status: 403, correlation,
      value: { service_instance_id: instance, error: { code: "PERMISSION_DENIED", message: "拒绝查询", details: null } } };
    vi.spyOn(current.client, "request").mockResolvedValueOnce(first).mockResolvedValue(denied);
    const pending = waitForTask(current, instance, 30000, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toMatchObject({ value: first.value, return_reason: "connection_lost", fresh: false, connection_error: denied });
  });
  it("单次连接提前超时仍报告连接失败", async () => {
    const current = connection();
    vi.spyOn(current.client, "request").mockResolvedValue(timeout());
    expect(await waitForTask(current, instance, 30000, new AbortController().signal)).toMatchObject({ return_reason: "connection_lost" });
  });
});
