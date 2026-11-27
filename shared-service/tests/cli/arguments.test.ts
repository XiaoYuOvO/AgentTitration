import { beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../../src/cli.js";
import { createLocalServiceClient } from "../../src/infrastructure/client/local-service-client.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { ClientResultKind, ClientWriteOutcome, ClientFailureCode } from "../../src/infrastructure/client/http-client.js";

vi.mock("../../src/infrastructure/client/local-service-client.js", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/infrastructure/client/local-service-client.js")>();
  return { ...original, createLocalServiceClient: vi.fn(async () => ({
    service_instance_id: "11111111-1111-4111-8111-111111111111",
    client: { request: vi.fn(async () => ({ kind: "response", status: 200, data: {} })) },
  })) };
});
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
const testId = "22222222-2222-4222-8222-222222222222";
const correlation = { purpose: ClientPurpose.Management, session_id: testId, service_instance_id: testId, request_id: testId };

describe("CLI 参数消费与拒绝顺序", () => {
  it.each([
    { argv: ["--help"], label: "service logs" }, { argv: ["task", "-h"], label: "task preflight" },
    { argv: ["service", "logs", "-h"], label: "--pico-id" },
    { argv: ["credentials", "rotate", "--help"], label: "vision|mcp|management" },
    { argv: ["data", "get", "--help"], label: "drugs|batches|sources|inventory|layout" },
    { argv: ["reconciliation", "get", "--help"], label: "open|resolved|all" },
    { argv: ["task", "preflight", "--help"], label: "management|mcp" },
    { argv: ["task", "revise-budget", "--help"], label: "mL，大于 0" },
  ])("离线帮助无需运行目录，列出 $label", async ({ argv, label }) => {
    expect(await runCli(argv)).toBe(0);
    expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining(label));
    expect(createLocalServiceClient).not.toHaveBeenCalled();
  });
  it.each([["failed", 1], ["unknown", 2], ["accepted", 0], ["running", 0], ["succeeded", 0]] as const)(
    "HTTP 成功后根据登记请求 %s 判定退出码", async (status, exit) => {
      const context = await createLocalServiceClient(".");
      vi.mocked(context.client.request).mockResolvedValueOnce({ kind: ClientResultKind.Response, status: 202, correlation,
        value: { service_instance_id: testId, data: { status, request_registered: true, purpose: ClientPurpose.Mcp,
          request_id: testId, service_instance_id: context.service_instance_id } } });
      vi.mocked(createLocalServiceClient).mockResolvedValueOnce(context);
      expect(await runCli(["request", "status", "--runtime=.", "--purpose=mcp",
        "--request-id=22222222-2222-4222-8222-222222222222"])).toBe(exit);
      if (exit) {
        expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining(`"status":"${status}"`));
        expect(console.error).toHaveBeenLastCalledWith(expect.stringContaining("原实例 " + context.service_instance_id));
        expect(console.error).toHaveBeenLastCalledWith(expect.stringContaining(`--purpose mcp --request-id ${testId}`));
      }
    });
  it("送达不明保留原请求号并以 2 退出", async () => {
    const context = await createLocalServiceClient(".");
    vi.mocked(context.client.request).mockResolvedValueOnce({ kind: ClientResultKind.Failure, status: null,
      code: ClientFailureCode.Timeout, write_outcome: ClientWriteOutcome.Uncertain, correlation });
    vi.mocked(createLocalServiceClient).mockResolvedValueOnce(context);
    expect(await runCli(["task", "pause", "--runtime=.", "--service-instance-id=" + context.service_instance_id,
      "--request-id=" + testId, "--task-id=" + testId, "--expected-task-version=1"])).toBe(2);
    expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining(testId));
    expect(console.error).toHaveBeenLastCalledWith(expect.stringContaining(`--purpose management --request-id ${testId}`));
  });
  it.each([
    ["service", "status", "--runtime", "."],
    ["service", "--runtime=.", "status"],
  ])("保持独立值和等号值语法：%j", async (...argv) => {
    expect(await runCli(argv)).toBe(0);
    expect(createLocalServiceClient).toHaveBeenCalledWith(".");
  });
  it.each([
    ["service", "status", "--runtime", ".", "--runtime=other"],
    ["service", "status", "--unknown=x"],
    ["service", "run", "--runtime=.", "--mock", "--pico-diagnostics"],
    ["service", "status", "--runtime"],
    ["service", "status", "--runtime", "--mock"],
    ["task", "submit", "--runtime=.", "--confirm="],
    ["task", "submit", "--runtime=.", "--confirm=other"],
  ])("非法参数在连接前拒绝：%j", async (...argv) => {
    expect(await runCli(argv)).toBe(1);
    expect(console.log).toHaveBeenLastCalledWith(JSON.stringify({ kind: "failure", code: "INVALID_ARGUMENTS" }));
    expect(createLocalServiceClient).not.toHaveBeenCalled();
  });
  it.each(["--confirm=false", "--confirm false"])("显式 false 先拒绝提交确认：%s", async token => {
    expect(await runCli(["task", "submit", "--runtime=.", ...token.split(" ")])).toBe(1);
    expect(console.log).toHaveBeenLastCalledWith(JSON.stringify({ kind: "failure", code: "CONFIRMATION_REQUIRED" }));
    expect(createLocalServiceClient).not.toHaveBeenCalled();
  });
  it.each([["--confirm"], ["--confirm", "true"], ["--confirm=true"]])("确认通过后保留模拟模式前置检查：%j", async (...confirm) => {
    expect(await runCli(["task", "submit", "--runtime=.", ...confirm, "--mock=false"])).toBe(1);
    expect(console.log).toHaveBeenLastCalledWith(JSON.stringify({ kind: "failure", code: "UNSUPPORTED_MODE" }));
    expect(createLocalServiceClient).not.toHaveBeenCalled();
  });
  it.each([{ endpoint_event_id: "44444444-4444-4444-8444-444444444444" },
    { action_id: "44444444-4444-4444-8444-444444444444", authorization_source: "现场操作员" }])("余液处置从恢复命令传入当前任务的管理请求 %j", async identity => {
    const task_id = "22222222-2222-4222-8222-222222222222", pause_id = "33333333-3333-4333-8333-333333333333";
    const residue_disposition = { ...identity, expected_device_state_version: 12,
      syringe_volume_ml: 0, syringe_position_steps: 0, note: "已现场清空" };
    expect(await runCli(["task", "resume", "--runtime=.", "--service-instance-id=11111111-1111-4111-8111-111111111111",
      "--task-id", task_id, "--expected-task-version=3", "--expected-plan-revision=1", "--pause-id", pause_id,
      "--residue-disposition", JSON.stringify(residue_disposition)])).toBe(0);
    const connected = await vi.mocked(createLocalServiceClient).mock.results.at(-1)?.value;
    expect(connected?.client.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: "POST", path: `/tasks/${task_id}/resume`,
      body: { expected_task_version: 3, expected_plan_revision: 1, pause_id, residue_disposition } }));
  });
  it("任务日志传递页限额和编码游标，每次仅发一个只读请求", async () => {
    const task_id = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
    expect(await runCli(["task", "logs", "--runtime=.", "--task-id", task_id, "--limit=2", "--cursor=a+b.c"])).toBe(0);
    const connected = await vi.mocked(createLocalServiceClient).mock.results.at(-1)?.value;
    expect(connected?.client.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "GET", path: `/tasks/${task_id.toLowerCase()}/logs?limit=2&cursor=a%2Bb.c`,
    }));
  });
  it.each(["0", "1e2"])("任务日志非法页限额在连接前拒绝：%s", async limit => {
    expect(await runCli(["task", "logs", "--runtime=.", "--task-id=11111111-1111-4111-8111-111111111111", `--limit=${limit}`])).toBe(1);
    expect(console.log).toHaveBeenLastCalledWith(JSON.stringify({ kind: "failure", code: "INVALID_ARGUMENTS" }));
    expect(createLocalServiceClient).not.toHaveBeenCalled();
  });
  it("公开入口继续拒绝稀疏参数数组", async () => {
    const argv = ["service", "status", "--runtime=."];
    argv.length += 1;
    expect(await runCli(argv)).toBe(1);
    expect(console.log).toHaveBeenLastCalledWith(JSON.stringify({ kind: "failure", code: "INVALID_ARGUMENTS" }));
    expect(createLocalServiceClient).not.toHaveBeenCalled();
  });
});
