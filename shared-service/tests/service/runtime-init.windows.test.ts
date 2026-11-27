import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { LayoutSchema } from "../../../contracts/src/layout.js";
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CredentialsSchema } from "../../../contracts/src/runtime.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ServiceConfigSchema } from "../../../contracts/src/service-config.js";
import { InitialInventoryViewSchema, RuntimeInitializationResultSchema, SourceCatalogSchema } from "../../../contracts/src/runtime-initialization.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { FileStatus, RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../src/ports/platform.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import { AtomicFilePublisher, CandidatePreparationStatus } from "../../src/infrastructure/persistence/candidate-file.js";
import { PublishedJournalReader } from "../../src/infrastructure/persistence/published-journal-reader.js";
import { validateSimulationSnapshotInput } from "../../src/infrastructure/simulation/snapshot-validation.js";

const cli_entry = fileURLToPath(new URL("../../../dist/shared-service/src/cli.js", import.meta.url));
const worker_entry = new URL("../../../dist/shared-service/src/infrastructure/platform/file-session-worker.js", import.meta.url);
const validateResult = createValidator(RuntimeInitializationResultSchema);
async function cli(args: string[]) {
  return new Promise<{ exit_code: number | null; text: string; value: unknown }>((done, reject) => {
    const child = spawn(process.execPath, [cli_entry, ...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const output: Buffer[] = [], errors: Buffer[] = [];
    child.stdout.on("data", (bytes: Buffer) => output.push(bytes));
    child.stderr.on("data", (bytes: Buffer) => errors.push(bytes));
    const timer = setTimeout(() => { child.kill(); reject(new Error("CLI initialization timed out.")); }, 45000);
    child.once("error", cause => { clearTimeout(timer); reject(cause); });
    child.once("close", exit_code => {
      clearTimeout(timer);
      const text = Buffer.concat(output).toString("utf8").trim();
      try { done({ exit_code, text, value: JSON.parse(text) }); }
      catch { reject(new Error(`Invalid CLI result: ${text}; ${Buffer.concat(errors).toString("utf8")}`)); }
    });
  });
}
async function json(path: string): Promise<unknown> { return JSON.parse(await readFile(path, "utf8")); }

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("真实CLI新目录初始化", () => {
  let root: string, runtime: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "at-runtime-init-")); runtime = join(root, "runtime"); });
  afterEach(async () => {
    const target = resolve(root);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("at-runtime-init-")) throw new Error("测试目录超出预期范围。");
    await rm(target, { recursive: true, force: true });
  });
  it("真实CLI初始化独立配置、凭据和权威日志，重复调用保持原文件与令牌", async () => {
    const initialized = await cli(["init", "--runtime", runtime]);
    expect(initialized.exit_code).toBe(0);
    const result = validateResult(initialized.value);
    if (!result.valid) throw new Error(JSON.stringify(result.issues));
    expect(result.value).toMatchObject({ status: "initialized", code: "ok", purposes: ["vision", "mcp", "management"] });
    const config = createValidator(ServiceConfigSchema)(await json(join(runtime, "config", "service.json")));
    const credentials = createValidator(CredentialsSchema)(await json(result.value.credential_path));
    const catalog = createValidator(SourceCatalogSchema)(await json(join(runtime, "data", "catalog.json")));
    const inventory = createValidator(InitialInventoryViewSchema)(await json(join(runtime, "data", "inventory.json")));
    const simulation = validateSimulationSnapshotInput(await json(join(runtime, "config", "simulation.json")));
    if (!config.valid || !credentials.valid || !catalog.valid || !inventory.valid || !simulation.valid) throw new Error("Initialization files failed schema validation.");
    expect(config.value.serial.device_instance_id).toBeNull();
    expect(config.value.devices.hardware_verified).toBe(false);
    for (const resource of Object.values(config.value.devices.resources)) {
      expect(resource.min_position).toBeNull(); expect(resource.max_position).toBeNull();
      expect(Object.values(resource.capabilities).every(value => value === false)).toBe(true);
    }
    expect(config.value.actions.pre_clean).toMatchObject({ intake_duty_u16: 1635, dispense_duty_u16: 4918, period_us: 20000 });
    const layout = createValidator(LayoutSchema)(await json(join(runtime, "config", "layout.json")));
    if (!layout.valid) throw new Error("Invalid initial layout.");
    expect(layout.value).toMatchObject({ targets: Array.from({ length: 15 }, (_, tube_id) => ({ tube_id })) });
    expect(catalog.value.sources).toHaveLength(2);
    expect(inventory.value.inventories.every(entry => entry.knowledge === StateCertainty.Unknown && entry.remaining === null)).toBe(true);
    const realSources = catalog.value.sources.map(source => source.source_id);
    expect(simulation.value.sources.every(source => !realSources.includes(source.source_id))).toBe(true);
    const tokens = Object.values(credentials.value.entries).map(entry => entry.token!);
    expect(new Set(tokens).size).toBe(3);
    for (const token of tokens) { expect(Buffer.from(token, "base64url")).toHaveLength(32); expect(initialized.text).not.toContain(token); }
    expect(initialized.text).not.toContain('"token"');
    expect(await readdir(join(runtime, "journal", "publications"))).toEqual([]);
    const ownership = new WindowsRuntimeOwnership(), acquired = await ownership.acquire(runtime);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    const started = await startRuntimeWritableFileSession({ ownership, lease: acquired.lease, worker_entry });
    if (started.status !== FileStatus.Ok) throw new Error(JSON.stringify(started.error));
    try {
      const reader = new PublishedJournalReader(started.value, 2), loaded = await reader.read();
      expect(loaded.status).toBe("verified_prefix");
      expect(reader.readDevice(config.value.data.simulation_device_id)?.value).toMatchObject({ comm_state: "UNSYNCED", armed: { knowledge: "unknown" } });
      for (const source of simulation.value.sources) expect(reader.readInventory(source.source_id)?.value.knowledge).toBe("known");
      const candidate = `journal/publications/.candidate-${randomUUID()}.json`, bytes = Buffer.from("{}\n");
      const prepared = await new AtomicFilePublisher(started.value).prepare(candidate, bytes);
      expect(prepared.status).toBe(CandidatePreparationStatus.Prepared);
      expect(await readFile(join(runtime, candidate))).toEqual(bytes);
    } finally {
      expect((await started.value.shutdown()).status).toBe(FileStatus.Ok);
      expect((await ownership.release(acquired.lease)).status).toBe(RuntimeReleaseStatus.Released);
    }
    const paths = ["config/service.json", "config/layout.json", "data/catalog.json", "data/inventory.json", "config/simulation.json",
      "credentials/access.json", "journal/manifest.json", "journal/initial.jsonl", "journal/baselines/initial.jsonl", "journal/generations/initial.json"];
    const before = await Promise.all(paths.map(path => readFile(join(runtime, path))));
    const offline = await cli(["service", "logs", "--runtime", runtime, "--offline", "--format=json"]);
    expect(offline.exit_code).toBe(0);
    expect(offline.value).toMatchObject({ first_available_seq: 1, items: expect.arrayContaining([
      expect.objectContaining({ event_type: "simulation_initialized", record_seq: 1 })]) });
    expect(await Promise.all(paths.map(path => readFile(join(runtime, path))))).toEqual(before);
    const repeated = await cli(["--runtime", runtime, "init", "--mock"]);
    expect(repeated.exit_code).toBe(0);
    expect(repeated.value).toMatchObject({ status: "already_initialized", code: "ok" });
    expect(await Promise.all(paths.map(path => readFile(join(runtime, path))))).toEqual(before);
    for (const token of tokens) expect(repeated.text).not.toContain(token);
    config.value.actions.pre_clean.waste_id = randomUUID();
    const brokenConfig = Buffer.from(JSON.stringify(config.value));
    await writeFile(join(runtime, "config", "service.json"), brokenConfig);
    expect((await cli(["init", "--runtime", runtime])).value).toMatchObject({ status: "recovery_required" });
    expect(await readFile(join(runtime, "config", "service.json"))).toEqual(brokenConfig);
    await writeFile(join(runtime, "config", "service.json"), before[0]!);
    layout.value.targets[0]!.camera_position_id = randomUUID();
    const brokenLayout = Buffer.from(JSON.stringify(layout.value));
    await writeFile(join(runtime, "config", "layout.json"), brokenLayout);
    expect((await cli(["init", "--runtime", runtime])).value).toMatchObject({ status: "recovery_required" });
    expect(await readFile(join(runtime, "config", "layout.json"))).toEqual(brokenLayout);
    await writeFile(join(runtime, "config", "layout.json"), before[1]!);
    const credentialPath = resolve(result.value.credential_path);
    if (credentialPath !== resolve(runtime, "credentials", "access.json")) throw new Error("凭据测试文件超出预期范围。");
    await rm(credentialPath);
    const startupFailed = await cli(["service", "run", "--runtime", runtime, "--mock"]);
    expect(startupFailed.exit_code).toBe(1);
    const diagnostics = await cli(["service", "diagnostics", "--runtime", runtime, "--offline", "--format=json"]);
    expect(diagnostics.exit_code).toBe(0);
    expect(diagnostics.value).toMatchObject({ incidents: [expect.objectContaining({ kind: "startup", code: "credentials_unavailable" })] });
    const incomplete = await cli(["init", "--runtime", runtime]);
    expect(incomplete.exit_code).toBe(1);
    expect(incomplete.value).toMatchObject({ status: "recovery_required", code: "recovery_required" });
    expect(await readFile(join(runtime, "journal", "initial.jsonl"))).toEqual(before[7]);
  }, 120000);
  it("旧目录缺少发布子目录时只校验并保留配置、凭据与日志", async () => {
    expect((await cli(["init", "--runtime", runtime])).exit_code).toBe(0);
    const publications = resolve(runtime, "journal", "publications");
    if (publications !== join(resolve(root), "runtime", "journal", "publications")) throw new Error("测试目录超出预期范围。");
    expect(await readdir(publications)).toEqual([]);
    await rmdir(publications);
    const paths = ["config/service.json", "credentials/access.json", "journal/manifest.json", "journal/initial.jsonl",
      "journal/baselines/initial.jsonl", "journal/generations/initial.json"];
    const original = await Promise.all(paths.map(path => readFile(join(runtime, path))));
    const inspected = await cli(["init", "--runtime", runtime]);
    expect(inspected.exit_code).toBe(0);
    expect(inspected.value).toMatchObject({ status: "already_initialized", code: "ok" });
    await expect(stat(publications)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await Promise.all(paths.map(path => readFile(join(runtime, path))))).toEqual(original);
  }, 60000);
  it("已有用户文件的目录返回恢复要求并保持文件原值", async () => {
    await mkdir(runtime);
    const original = Buffer.from("user runtime data\n"), path = join(runtime, "original.bin");
    await writeFile(path, original);
    const result = await cli(["init", "--runtime", runtime]);
    expect(result.exit_code).toBe(1);
    expect(result.value).toMatchObject({ status: "recovery_required" });
    expect(await readFile(path)).toEqual(original);
    await expect(readFile(join(runtime, "journal", "manifest.json"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 60000);
  it("被持有的目录报告占用，显式真实模式在创建目录前拒绝", async () => {
    const unsupported = await cli(["init", "--runtime", runtime, "--mock=false"]);
    expect(unsupported.exit_code).toBe(1);
    expect(unsupported.value).toMatchObject({ code: "UNSUPPORTED_MODE" });
    await expect(readFile(join(runtime, "config", "service.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await mkdir(runtime);
    const ownership = new WindowsRuntimeOwnership(), acquired = await ownership.acquire(runtime);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    try {
      const result = await cli(["init", "--runtime", runtime]);
      expect(result.exit_code).toBe(1); expect(result.value).toMatchObject({ status: "occupied", code: "occupied" });
    } finally { expect((await ownership.release(acquired.lease)).status).toBe(RuntimeReleaseStatus.Released); }
  }, 60000);
});
