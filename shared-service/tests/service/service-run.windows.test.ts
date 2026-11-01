import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { watch } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CredentialsSchema, DiscoverySchema } from "../../../contracts/src/runtime.js";
import type { Discovery } from "../../../contracts/src/runtime.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { RuntimeServiceResultSchema } from "../../../contracts/src/runtime-service.js";
import { ServiceResponseSchema, TaskSubmitResponseSchema } from "../../../contracts/src/service-http.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../src/ports/platform.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";

const cli_entry = fileURLToPath(new URL("../../../dist/shared-service/src/cli.js", import.meta.url));
const validateDiscovery = createValidator(DiscoverySchema), validateService = createValidator(ServiceResponseSchema);
const controlled_entry = fileURLToPath(new URL("../fixtures/service-run-child.mjs", import.meta.url));
const children = new Set<ChildProcess>();
function cli(args: string[], controlled = false, preload?: string) {
  const entry = preload ? ["--import", preload, cli_entry] : [cli_entry];
  const child = spawn(process.execPath, controlled ? [controlled_entry, cli_entry, ...args] : [...entry, ...args],
    { stdio: controlled ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"], windowsHide: true });
  children.add(child);
  const result = new Promise<{ code: number | null; value: unknown; text: string }>((done, reject) => {
    const output: Buffer[] = [], errors: Buffer[] = [];
    child.stdout!.on("data", (bytes: Buffer) => output.push(bytes)); child.stderr!.on("data", (bytes: Buffer) => errors.push(bytes));
    const timer = setTimeout(() => { child.kill(); reject(new Error("CLI process timed out.")); }, preload ? 30000 : 90000);
    child.once("error", cause => { clearTimeout(timer); reject(cause); });
    child.once("close", code => {
      clearTimeout(timer); children.delete(child);
      try {
        expect(Buffer.concat(errors).toString("utf8")).toBe("");
        const text = Buffer.concat(output).toString("utf8").trim();
        done({ code, value: JSON.parse(text), text });
      } catch (cause) { reject(cause); }
    });
  });
  return { child, result };
}
function discovery(runtime: string, running: ReturnType<typeof cli>, previous_instance_id?: string): Promise<Discovery> {
  return new Promise((done, reject) => {
    let finished = false;
    const watcher = watch(join(runtime, "discovery"), () => { void load(); });
    const timer = setTimeout(() => finish(new Error("Discovery publication timed out.")), 45000);
    function finish(error: Error | null, found?: Discovery) {
      if (finished) return;
      finished = true; watcher.close(); clearTimeout(timer);
      if (error) reject(error); else done(found!);
    }
    async function load() {
      try {
        const checked = validateDiscovery(JSON.parse(await readFile(join(runtime, "discovery", "service.json"), "utf8")));
        if (checked.valid && checked.value.service_instance_id !== previous_instance_id) finish(null, checked.value);
      } catch {}
    }
    void running.result.then(() => finish(new Error("Service exited before discovery.")), cause => finish(cause instanceof Error ? cause : new Error("Service failed.")));
    void load();
  });
}
async function stopped(running: ReturnType<typeof cli>, signal: NodeJS.Signals = "SIGINT") {
  running.child.send(signal);
  const result = await running.result;
  expect(result.code).toBe(0);
  expect(createValidator(RuntimeServiceResultSchema)(result.value).valid).toBe(true);
  expect(result.value).toMatchObject({ status: "stopped", code: "ok" });
}
async function status(found: Discovery, token?: string) {
  const response = await fetch(`http://127.0.0.1:${found.port}/v1/service`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(10000) });
  const checked = validateService(await response.json());
  if (!checked.valid) throw new Error("Invalid service response.");
  return { status: response.status, value: checked.value };
}
async function available(runtime: string) {
  const ownership = new WindowsRuntimeOwnership(), acquired = await ownership.acquire(runtime);
  if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error("Runtime ownership was not released.");
  expect((await ownership.release(acquired.lease)).status).toBe(RuntimeReleaseStatus.Released);
}
const dataPaths = ["config/service.json", "config/layout.json", "data/catalog.json", "data/inventory.json", "config/simulation.json", "credentials/access.json",
  "journal/manifest.json", "journal/initial.jsonl", "journal/baselines/initial.jsonl", "journal/generations/initial.json"];
describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("只读独立服务真实CLI", () => {
  let root: string, runtime: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "at-service-run-")); runtime = join(root, "runtime"); });
  afterEach(async () => {
    await Promise.all([...children].map(child => new Promise<void>(done => { child.once("close", () => done()); child.kill(); })));
    const target = resolve(root);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("at-service-run-")) throw new Error("测试目录超出预期范围。");
    await rm(target, { recursive: true, force: true });
  });
  it("前台启动、认证诊断、独占与只读门禁，退出撤销后可重启且原数据不变", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const before = await Promise.all(dataPaths.map(path => readFile(join(runtime, path))));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(before[5]!.toString("utf8")));
    if (!credentials.valid) throw new Error("Invalid credentials fixture.");
    const token = credentials.value.entries.management.token!;
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running);
    expect(found).toMatchObject({ startup_status: "read_only", host: "127.0.0.1" });
    expect((await status(found)).status).toBe(401);
    expect((await status(found, token)).value.data).toMatchObject({ startup_status: "read_only", startup_blocked: "writable_recovery_unavailable",
      storage_status: "read_only", device_ready: false, hardware_verified: false,
      capabilities: { plan_preview: false, task_submit: false, task_read: false, request_read: false } });
    const reported = await cli(["--runtime", runtime, "service", "status"]).result;
    expect(reported.code).toBe(0); expect(reported.value).toMatchObject({ kind: "response", status: 200 });
    const submitted = await fetch(`http://127.0.0.1:${found.port}/v1/tasks`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ service_instance_id: found.service_instance_id, request_id: randomUUID(), confirm: true, mock: true, move_list: [{ action: ActionType.Wait, seconds: 0.001 }] }), signal: AbortSignal.timeout(10000) });
    const refused = createValidator(TaskSubmitResponseSchema)(await submitted.json());
    if (!refused.valid) throw new Error("Invalid task rejection.");
    expect(submitted.status).toBe(503); expect(refused.value).toMatchObject({ request_registered: false, error: { code: "STORAGE_UNAVAILABLE" } });
    const competing = await cli(["service", "run", "--runtime", runtime]).result;
    expect(competing.code).toBe(1); expect(competing.value).toMatchObject({ status: "failed", code: "occupied" });
    await stopped(running);
    await expect(readFile(join(runtime, "discovery", "service.json"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(JSON.parse(await readFile(join(runtime, "discovery", `.retired-${found.service_instance_id}.json`), "utf8"))).toEqual(found);
    await available(runtime);
    const restarted = cli(["service", "run", "--runtime", runtime, "--mock"], true), next = await discovery(runtime, restarted);
    expect(next.service_instance_id).not.toBe(found.service_instance_id);
    await stopped(restarted, "SIGTERM");
    expect(await Promise.all(dataPaths.map(path => readFile(join(runtime, path))))).toEqual(before);
    for (const entry of Object.values(credentials.value.entries)) expect(reported.text).not.toContain(entry.token!);
  }, 120000);
  it("真实服务被终止后，新持有者退役旧发现并启动新实例，旧运行文件保持原值", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const before = await Promise.all(dataPaths.map(path => readFile(join(runtime, path))));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(before[5]!.toString("utf8")));
    if (!credentials.valid) throw new Error("Invalid credentials fixture.");
    const running = cli(["service", "run", "--runtime", runtime], true), original = await discovery(runtime, running);
    const old = await readFile(join(runtime, "discovery", "service.json"));
    const terminated = running.result.catch(() => undefined);
    expect(running.child.kill()).toBe(true);
    await terminated;
    expect(await readFile(join(runtime, "discovery", "service.json"))).toEqual(old);
    await available(runtime);
    const restarted = cli(["service", "run", "--runtime", runtime], true), next = await discovery(runtime, restarted, original.service_instance_id);
    expect(next.pid).toBe(restarted.child.pid);
    expect(next.service_instance_id).not.toBe(original.service_instance_id);
    expect((await status(next, credentials.value.entries.management.token!)).value.service_instance_id).toBe(next.service_instance_id);
    const retired = (await readdir(join(runtime, "discovery"))).filter(name => name.startsWith(`.stale-${original.service_instance_id}-`));
    expect(retired).toHaveLength(1);
    expect(await readFile(join(runtime, "discovery", retired[0]!))).toEqual(old);
    await stopped(restarted);
    expect(await Promise.all(dataPaths.map(path => readFile(join(runtime, path))))).toEqual(before);
  }, 90000);
  it("文件会话排空失败时，真实入口输出原失败并退出，目录由进程退出释放", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const preload = new URL("../fixtures/service-run-failure.mjs", import.meta.url).href;
    const failed = await cli(["service", "run", "--runtime", runtime], false, preload).result;
    expect(failed.code).toBe(1);
    expect(createValidator(RuntimeServiceResultSchema)(failed.value).valid).toBe(true);
    expect(failed.value).toMatchObject({ status: "failed", code: "credentials_unavailable" });
    expect(JSON.parse(await readFile(join(runtime, "failure-trace.json"), "utf8"))).toEqual({ shutdown_failed: true });
    await available(runtime);
    await expect(readFile(join(runtime, "discovery", "service.json"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 60000);
  it("配置和日志损坏仅开放诊断，无效凭据拒绝启动，原文件与旧发现入口保留", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const before = await Promise.all(dataPaths.map(path => readFile(join(runtime, path))));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(before[5]!.toString("utf8")));
    if (!credentials.valid) throw new Error("Invalid credentials fixture.");
    for (const index of [0, 7]) {
      const path = join(runtime, dataPaths[index]!);
      await writeFile(path, "damaged input\n");
      const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running);
      expect((await status(found, credentials.value.entries.management.token!)).value.data).toMatchObject({ startup_blocked: "runtime_validation_failed" });
      await stopped(running); expect(await readFile(path, "utf8")).toBe("damaged input\n");
      await writeFile(path, before[index]!);
    }
    await writeFile(join(runtime, "credentials", "access.json"), "invalid credentials\n");
    const rejected = await cli(["service", "run", "--runtime", runtime]).result;
    expect(rejected.code).toBe(1); expect(rejected.value).toMatchObject({ status: "failed", code: "credentials_unavailable" });
    await available(runtime);
    await expect(readFile(join(runtime, "discovery", "service.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(join(runtime, "credentials", "access.json"), before[5]!);
    const old = Buffer.from("old discovery\n");
    await writeFile(join(runtime, "discovery", "service.json"), old);
    const conflicted = await cli(["service", "run", "--runtime", runtime]).result;
    expect(conflicted.code).toBe(1); expect(conflicted.value).toMatchObject({ status: "failed", code: "publication_failed" });
    expect(await readFile(join(runtime, "discovery", "service.json"))).toEqual(old);
    await available(runtime);
    const unsupported = await cli(["service", "run", "--runtime", runtime, "--mock=false"]).result;
    expect(unsupported.code).toBe(1); expect(unsupported.value).toMatchObject({ code: "UNSUPPORTED_MODE" });
    expect(await Promise.all(dataPaths.map(path => readFile(join(runtime, path))))).toEqual(before);
  }, 150000);
});
