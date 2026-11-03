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
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { RuntimeServiceResultSchema } from "../../../contracts/src/runtime-service.js";
import { ServiceResponseSchema, TaskSubmitResponseSchema, TaskResponseSchema } from "../../../contracts/src/service-http.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../src/ports/platform.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { FileStatus } from "../../src/ports/platform.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { startRuntimeReadSession } from "../../src/infrastructure/platform/runtime-read-session.js";
import { ServiceConfigSchema } from "../../../contracts/src/service-config.js";
import { SimulationSnapshotSchema } from "../../../contracts/src/simulation-snapshot.js";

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
async function ready(found: Discovery, token: string): Promise<void> {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if ((await status(found, token)).value.data?.capabilities.task_submit) return;
    await new Promise(done => setTimeout(done, 20));
  }
  throw new Error("Service did not open task admission.");
}
async function task(found: Discovery, token: string, task_id: string, expected: TaskStatus) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const response = await fetch(`http://127.0.0.1:${found.port}/v1/tasks/${task_id}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    const checked = createValidator(TaskResponseSchema)(await response.json());
    if (!checked.valid) throw new Error("Invalid task response.");
    const current = checked.value.data;
    if (current?.execution_blocked && expected !== TaskStatus.Interrupted) throw new Error(`Task blocked: ${JSON.stringify(current)}; service=${JSON.stringify((await status(found, token)).value.data)}`);
    if (current?.status === expected && (expected !== TaskStatus.Running
      || (current.progress?.action === ActionType.Wait && current.progress.deadline_at !== null))) return current;
    await new Promise(done => setTimeout(done, 20));
  }
  throw new Error("Task did not reach expected state.");
}
async function available(runtime: string) {
  const ownership = new WindowsRuntimeOwnership(), acquired = await ownership.acquire(runtime);
  if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error("Runtime ownership was not released.");
  expect((await ownership.release(acquired.lease)).status).toBe(RuntimeReleaseStatus.Released);
}
async function state(runtime: string, device_id: string, source_id: string, task_id?: string) {
  const ownership = new WindowsRuntimeOwnership(), acquired = await ownership.acquire(runtime);
  if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error("Runtime ownership was not released.");
  const worker_entry = new URL("../../../dist/shared-service/src/infrastructure/platform/read-session-worker.js", import.meta.url);
  const session = await startRuntimeReadSession({ ownership, lease: acquired.lease, worker_entry });
  if (session.status !== FileStatus.Ok) throw new Error("Read session unavailable.");
  try {
    const reader = new PublishedJournalReader(session.value, 3);
    expect((await reader.read()).status).toBe("verified_prefix");
    return { device: reader.readDevice(device_id)!, inventory: reader.readInventory(source_id)!, task: task_id ? reader.readTask(task_id) : null };
  } finally {
    expect((await session.value.shutdown()).status).toBe(FileStatus.Ok);
    expect((await ownership.release(acquired.lease)).status).toBe(RuntimeReleaseStatus.Released);
  }
}
function acceptedTaskId(result: Awaited<ReturnType<typeof cli>["result"]>): string {
  expect(result.code).toBe(0);
  if (!result.value || typeof result.value !== "object" || !("value" in result.value)) throw new Error("Invalid CLI submission.");
  const response = createValidator(TaskSubmitResponseSchema)(result.value.value);
  if (!response.valid || !response.value.data || response.value.data.task_id === null) throw new Error("Missing accepted task.");
  expect(response.value.request_registered).toBe(true);
  return response.value.data.task_id;
}
const dataPaths = ["config/service.json", "config/layout.json", "data/catalog.json", "data/inventory.json", "config/simulation.json", "credentials/access.json",
  "journal/manifest.json", "journal/initial.jsonl", "journal/baselines/initial.jsonl", "journal/generations/initial.json"];
describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("恢复后独立模拟服务真实CLI", () => {
  let root: string, runtime: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "at-service-run-")); runtime = join(root, "runtime"); });
  afterEach(async () => {
    await Promise.all([...children].map(child => new Promise<void>(done => { child.once("close", () => done()); child.kill(); })));
    const target = resolve(root);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("at-service-run-")) throw new Error("测试目录超出预期范围。");
    await rm(target, { recursive: true, force: true });
  });
  it("恢复启动后真实CLI完成等待与UV，重启保留库存扣减且原数据不变", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const before = await Promise.all(dataPaths.map(path => readFile(join(runtime, path))));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(before[5]!.toString("utf8")));
    if (!credentials.valid) throw new Error("Invalid credentials fixture.");
    const token = credentials.value.entries.management.token!;
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running);
    expect(found).toMatchObject({ startup_status: "ready", host: "127.0.0.1" });
    expect((await status(found)).status).toBe(401);
    await ready(found, token);
    expect((await status(found, token)).value.data).toMatchObject({ startup_status: "ready",
      storage_status: "verified", device_ready: true, hardware_verified: false,
      capabilities: { plan_preview: true, task_submit: true, task_read: true, request_read: true, supported_plans: ["all_wait", "single_uv"] } });
    const reported = await cli(["--runtime", runtime, "service", "status"]).result;
    expect(reported.code).toBe(0); expect(reported.value).toMatchObject({ kind: "response", status: 200 });
    const plan = join(runtime, "wait-plan.json"), request_id = randomUUID();
    await writeFile(plan, JSON.stringify({ move_list: [{ action: ActionType.Wait, seconds: 3.5 }] }));
    const submitted = await cli(["task", "submit", "--runtime", runtime, "--plan", plan, "--confirm",
      "--service-instance-id", found.service_instance_id, "--request-id", request_id]).result;
    expect(submitted.code).toBe(0);
    if (!submitted.value || typeof submitted.value !== "object" || !("value" in submitted.value)) throw new Error("Invalid CLI submission.");
    const accepted = createValidator(TaskSubmitResponseSchema)(submitted.value.value);
    if (!accepted.valid || !accepted.value.data || accepted.value.data.task_id === null) throw new Error("Missing accepted task.");
    expect(accepted.value.request_registered).toBe(true);
    const task_id = accepted.value.data.task_id;
    expect((await task(found, token, task_id, TaskStatus.Succeeded)).status).toBe(TaskStatus.Succeeded);
    const queried = await cli(["task", "status", "--runtime", runtime, "--task-id", task_id]).result;
    expect(queried.code).toBe(0); expect(queried.value).toMatchObject({ kind: "response", status: 200, value: { data: { task_id, status: "succeeded" } } });
    const registered = await cli(["request", "status", "--runtime", runtime, "--purpose", "management", "--request-id", request_id]).result;
    expect(registered.code).toBe(0); expect(registered.value).toMatchObject({ kind: "response", status: 200, value: { data: { task_id, status: "succeeded" } } });
    const uv_plan = join(runtime, "uv-plan.json"), uv_request = randomUUID();
    await writeFile(uv_plan, JSON.stringify({ move_list: [{ action: ActionType.Uv, volume_ml: 0.00875 }] }));
    const submitUv = (instance: string, request: string) => cli(["task", "submit", "--runtime", runtime, "--plan", uv_plan, "--confirm",
      "--service-instance-id", instance, "--request-id", request]).result;
    const uv_task = acceptedTaskId(await submitUv(found.service_instance_id, uv_request));
    const completed_uv = await task(found, token, uv_task, TaskStatus.Succeeded);
    expect(completed_uv.budgets[0]).toMatchObject({ used_steps: "500", reserved_steps: "0" });
    expect(acceptedTaskId(await submitUv(found.service_instance_id, uv_request))).toBe(uv_task);
    const competing = await cli(["service", "run", "--runtime", runtime]).result;
    expect(competing.code).toBe(1); expect(competing.value).toMatchObject({ status: "failed", code: "occupied" });
    await stopped(running);
    await expect(readFile(join(runtime, "discovery", "service.json"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(JSON.parse(await readFile(join(runtime, "discovery", `.retired-${found.service_instance_id}.json`), "utf8"))).toEqual(found);
    await available(runtime);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(before[0]!.toString("utf8")));
    const snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(before[4]!.toString("utf8")));
    if (!config.valid || !snapshot.valid) throw new Error("Invalid runtime fixture.");
    const device_id = config.value.data.simulation_device_id, source_id = snapshot.value.bindings.uv_pump;
    const first = await state(runtime, device_id, source_id);
    expect(first.inventory.value.remaining).toEqual({ numerator: "99991250", denominator: "1" });
    expect(first.device.value.resources.UV.position.value).toBe(500);
    const restarted = cli(["service", "run", "--runtime", runtime, "--mock"], true), next = await discovery(runtime, restarted);
    expect(next.service_instance_id).not.toBe(found.service_instance_id); await ready(next, token);
    expect((await task(next, token, uv_task, TaskStatus.Succeeded)).budgets).toEqual(completed_uv.budgets);
    const next_uv = acceptedTaskId(await submitUv(next.service_instance_id, randomUUID()));
    expect(next_uv).not.toBe(uv_task);
    expect((await task(next, token, next_uv, TaskStatus.Succeeded)).budgets[0]).toMatchObject({ used_steps: "500" });
    await stopped(restarted, "SIGTERM");
    const second = await state(runtime, device_id, source_id);
    expect(second.inventory.value.remaining).toEqual({ numerator: "99982500", denominator: "1" });
    expect(second.device.value.resources.UV.position.value).toBe(500);
    expect(second.device.value.communication_generation).not.toBe(first.device.value.communication_generation);
    for (const run of [first, second]) expect(run.device.value.resources).toMatchObject({
      SYRINGE: { stopped: { knowledge: "known", value: true, basis: "board_reported" } },
      WATER: { stopped: { knowledge: "known", value: true, basis: "board_reported" } },
    });
    expect(second.device.value.resources.SYRINGE.stopped.evidence_ids).not.toEqual(first.device.value.resources.SYRINGE.stopped.evidence_ids);
    expect(await Promise.all(dataPaths.map(path => readFile(join(runtime, path))))).toEqual(before);
    for (const entry of Object.values(credentials.value.entries)) expect(reported.text).not.toContain(entry.token!);
  }, 180000);
  it("在途UV退出期间持续保活，结算后关闭设备并释放目录", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config", "service.json"), "utf8")));
    const snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config", "simulation.json"), "utf8")));
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials", "access.json"), "utf8")));
    if (!config.valid || !snapshot.valid || !credentials.valid) throw new Error("Invalid runtime fixture.");
    const preload = new URL("../fixtures/service-run-uv-drain.mjs", import.meta.url).href;
    const running = cli(["service", "run", "--runtime", runtime], false, preload), found = await discovery(runtime, running);
    const token = credentials.value.entries.management.token!; await ready(found, token);
    const response = await fetch(`http://127.0.0.1:${found.port}/v1/tasks`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ service_instance_id: found.service_instance_id, request_id: randomUUID(), confirm: true, mock: true,
        move_list: [{ action: ActionType.Uv, volume_ml: 0.00875 }] }), signal: AbortSignal.timeout(10000) });
    const accepted = createValidator(TaskSubmitResponseSchema)(await response.json());
    if (!accepted.valid || !accepted.value.data?.task_id) throw new Error("Missing accepted UV task.");
    const result = await running.result;
    expect(result.code).toBe(0); expect(result.value).toMatchObject({ status: "stopped", code: "ok" });
    await available(runtime);
    const final = await state(runtime, config.value.data.simulation_device_id, snapshot.value.bindings.uv_pump, accepted.value.data.task_id);
    expect(final.task?.value.status).toBe(TaskStatus.Succeeded);
    expect(final.task?.value.budgets[0]).toMatchObject({ used_steps: "500", reserved_steps: "0" });
    expect(final.inventory.value.remaining).toEqual({ numerator: "99991250", denominator: "1" });
    expect(final.device.value.resources.UV.position.value).toBe(500);
    await expect(readFile(join(runtime, "discovery", "service.json"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 90000);
  it("长等待退出后重启为中断，旧任务保留且继续占用名额", async () => {
    expect((await cli(["init", "--runtime", runtime]).result).code).toBe(0);
    const credentials = createValidator(CredentialsSchema)(JSON.parse(await readFile(join(runtime, "credentials", "access.json"), "utf8")));
    if (!credentials.valid) throw new Error("Invalid credentials fixture.");
    const token = credentials.value.entries.management.token!;
    const running = cli(["service", "run", "--runtime", runtime], true), found = await discovery(runtime, running);
    await ready(found, token);
    const response = await fetch(`http://127.0.0.1:${found.port}/v1/tasks`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ service_instance_id: found.service_instance_id, request_id: randomUUID(), confirm: true, mock: true,
        move_list: [{ action: ActionType.Wait, seconds: 3600 }] }), signal: AbortSignal.timeout(10000) });
    const accepted = createValidator(TaskSubmitResponseSchema)(await response.json());
    if (!accepted.valid || !accepted.value.data || accepted.value.data.task_id === null) throw new Error("Missing accepted task.");
    const task_id = accepted.value.data.task_id, before = await task(found, token, task_id, TaskStatus.Running);
    const stopped_at = Date.now(); await stopped(running);
    expect(Date.now() - stopped_at).toBeLessThan(10000);
    await available(runtime);
    const restarted = cli(["service", "run", "--runtime", runtime], true), next = await discovery(runtime, restarted);
    await ready(next, token);
    expect((await status(next, token)).value.data).toMatchObject({ device_ready: false, capabilities: { supported_plans: ["all_wait"] } });
    const recovered = await task(next, token, task_id, TaskStatus.Interrupted);
    expect(recovered.progress).toEqual(before.progress);
    expect(recovered.execution_blocked).toBe("RECOVERY_REQUIRED");
    const fresh = await fetch(`http://127.0.0.1:${next.port}/v1/tasks`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ service_instance_id: next.service_instance_id, request_id: randomUUID(), confirm: true, mock: true,
        move_list: [{ action: ActionType.Wait, seconds: 0.01 }] }), signal: AbortSignal.timeout(10000) });
    const busy = createValidator(TaskSubmitResponseSchema)(await fresh.json());
    if (!busy.valid) throw new Error("Invalid busy response.");
    expect(busy.value).toMatchObject({ request_registered: false, error: { code: "EXPERIMENT_BUSY" } });
    expect((await task(next, token, task_id, TaskStatus.Interrupted)).progress).toEqual(before.progress);
    await stopped(restarted, "SIGTERM");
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
