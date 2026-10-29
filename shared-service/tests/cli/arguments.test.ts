import { beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../../src/cli.js";
import { createLocalServiceClient } from "../../src/infrastructure/client/local-service-client.js";

vi.mock("../../src/infrastructure/client/local-service-client.js", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/infrastructure/client/local-service-client.js")>();
  return { ...original, createLocalServiceClient: vi.fn(async () => ({
    service_instance_id: "11111111-1111-4111-8111-111111111111",
    client: { request: vi.fn(async () => ({ kind: "response", status: 200, data: {} })) },
  })) };
});
beforeEach(() => { vi.spyOn(console, "log").mockImplementation(() => {}); });

describe("CLI 参数消费与拒绝顺序", () => {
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
  it.each([["--confirm"], ["--confirm", "true"], ["--confirm=true"]])("确认通过后保留模拟模式门禁：%j", async (...confirm) => {
    expect(await runCli(["task", "submit", "--runtime=.", ...confirm, "--mock=false"])).toBe(1);
    expect(console.log).toHaveBeenLastCalledWith(JSON.stringify({ kind: "failure", code: "UNSUPPORTED_MODE" }));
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
