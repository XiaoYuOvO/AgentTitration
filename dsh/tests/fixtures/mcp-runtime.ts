import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { watch } from "node:fs";
import { logicalFileBytes } from "../../../shared-service/tests/fixtures/journal-records.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect } from "vitest";
import { DiscoverySchema } from "../../../contracts/src/runtime.js";
import type { Discovery } from "../../../contracts/src/runtime.js";
import { RuntimeServiceResultSchema } from "../../../contracts/src/runtime-service.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { McpToolName } from "../../src/mcp/schemas.js";

const cli_entry = fileURLToPath(new URL("../../../dist/shared-service/src/cli.js", import.meta.url));
const controlled_entry = fileURLToPath(new URL("../../../shared-service/tests/fixtures/service-run-child.mjs", import.meta.url));
const mcp_entry = fileURLToPath(new URL("../../../dist/dsh/src/mcp/stdio.js", import.meta.url));
const delay_preload = new URL("./mcp-runtime-delay.mjs", import.meta.url).href;
const data_paths = ["config/service.json", "config/layout.json", "data/catalog.json", "data/inventory.json", "config/simulation.json",
  "credentials/access.json", "journal/manifest.json", "journal/initial.jsonl", "journal/baselines/initial.jsonl", "journal/generations/initial.json"];
function launch(args: string[], controlled: boolean, delayed_motion: boolean, interactive: boolean) {
  const child = spawn(process.execPath, controlled ? [...(delayed_motion ? ["--import", delay_preload] : []), controlled_entry, cli_entry, ...args] : [cli_entry, ...args],
    { stdio: controlled ? ["ignore", "pipe", "pipe", "ipc"] : [interactive ? "pipe" : "ignore", "pipe", "pipe"], windowsHide: true });
  const result = new Promise<{ code: number | null; text: string; errors: string }>((done, reject) => {
    const output: Buffer[] = [], errors: Buffer[] = [];
    child.stdout!.on("data", (bytes: Buffer) => output.push(bytes)); child.stderr!.on("data", (bytes: Buffer) => errors.push(bytes));
    child.once("error", reject);
    child.once("close", code => done({ code, text: Buffer.concat(output).toString("utf8").trim(), errors: Buffer.concat(errors).toString("utf8") }));
  });
  return { child, result };
}
type Running = ReturnType<typeof launch>;
function discovery(runtime: string, running: Running, previous?: string): Promise<Discovery> {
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
        const checked = createValidator(DiscoverySchema)(JSON.parse(await readFile(join(runtime, "discovery/service.json"), "utf8")));
        if (checked.valid && checked.value.service_instance_id !== previous) finish(null, checked.value);
      } catch {}
    }
    void running.result.then(result => finish(new Error(`Service exited before discovery: ${result.text}; ${result.errors}`)),
      cause => finish(cause instanceof Error ? cause : new Error("Service failed.")));
    void load();
  });
}
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
export async function callMcp(client: Client, name: McpToolName, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  expect(result).not.toHaveProperty("structuredContent");
  const contents = result.content;
  if (!Array.isArray(contents) || contents.length !== 1 || contents[0]?.type !== "text" || typeof contents[0].text !== "string") throw new Error("Invalid MCP text result.");
  const body: unknown = JSON.parse(contents[0].text);
  if (!object(body)) throw new Error("Invalid MCP result object.");
  return { result, body };
}
export async function createMcpRuntime() {
  const root = await mkdtemp(join(tmpdir(), "at-mcp-runtime-")), runtime = join(root, "runtime");
  const children = new Set<ChildProcess>(), clients = new Map<Client, Promise<void>>();
  async function disconnect(client: Client) {
    const closed = clients.get(client);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await client.close();
      await Promise.race([closed, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("MCP process did not close.")), 10000);
      })]);
      clients.delete(client);
    } finally { clearTimeout(timer); }
  }
  async function close() {
    try { await Promise.all([...clients.keys()].map(disconnect)); }
    finally {
      await Promise.all([...children].map(child => new Promise<void>(done => { child.once("close", () => done()); child.kill(); })));
      const target = resolve(root);
      if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("at-mcp-runtime-")) throw new Error("Test directory outside expected root.");
      await rm(target, { recursive: true, force: true });
    }
  }
  function run(args: string[], controlled = false, delayed_motion = true, interactive = false) {
    const running = launch(args, controlled, delayed_motion, interactive); children.add(running.child);
    void running.result.then(() => children.delete(running.child), () => children.delete(running.child));
    return running;
  }
  let original: Buffer[];
  try {
    const initializing = run(["init", "--runtime", runtime]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const initialized = await Promise.race([initializing.result, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Runtime initialization timed out.")), 45000);
      })]);
      expect(initialized.code).toBe(0); expect(initialized.errors).toBe("");
    } finally { clearTimeout(timer); }
    original = await Promise.all(data_paths.map(path => logicalFileBytes(runtime, path)));
  } catch (error) { await close(); throw error; }
  return { runtime,
    interactiveCli: (args: string[]) => run([...args, "--runtime", runtime], false, false, true),
    runCli: (args: string[]) => run([...args, "--runtime", runtime]).result,
    async start(previous?: string, options: Readonly<{ delayed_motion?: boolean }> = {}) {
      const running = run(["service", "run", "--runtime", runtime], true, options.delayed_motion ?? true);
      return { ...running, found: await discovery(runtime, running, previous) };
    },
    async stop(running: Running) {
      running.child.send("SIGINT");
      const result = await running.result;
      expect(result.code).toBe(0); expect(result.errors).toBe("");
      const checked = createValidator(RuntimeServiceResultSchema)(JSON.parse(result.text));
      expect(checked.valid).toBe(true); expect(JSON.parse(result.text)).toMatchObject({ status: "stopped", code: "ok" });
    },
    async connect() {
      const client = new Client({ name: "independent-runtime-acceptance", version: "1" });
      const transport = new StdioClientTransport({ command: process.execPath, args: [mcp_entry, "--runtime", runtime], stderr: "inherit" });
      const closed = new Promise<void>(done => { transport.onclose = done; });
      clients.set(client, closed);
      await client.connect(transport);
      return client;
    },
    disconnect,
    async unchanged() { expect(await Promise.all(data_paths.map(path => logicalFileBytes(runtime, path)))).toEqual(original); },
    close,
  };
}
export type McpRuntime = Awaited<ReturnType<typeof createMcpRuntime>>;
