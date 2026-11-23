import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const run = promisify(execFile);
const npm = process.env.npm_execpath;
const parent = resolve(tmpdir());
if (process.platform !== "win32" || process.arch !== "x64") throw new Error("M1 包验收需要 Windows x64。");
if (!npm || !isAbsolute(npm)) throw new Error("请通过 npm run test:package 运行验收。");

const temp = await mkdtemp(join(parent, "at-package-"));
const runtime = join(temp, "runtime");
const installed = join(temp, "node_modules", "agent-titration");
const options = { cwd: temp, windowsHide: true, timeout: 180000, maxBuffer: 16 * 1024 * 1024 };
const cli = join(installed, "dist/shared-service/src/cli.js");
const mcp = join(installed, "dist/dsh/src/mcp/stdio.js");

async function install() {
  const { stdout } = await run(process.execPath, [npm, "pack", "--json", "--ignore-scripts", "--pack-destination", temp], { ...options, cwd: root });
  const [{ filename, bundled, files }] = JSON.parse(stdout);
  assert.equal(filename, basename(filename));
  for (const dependency of ["serialport", "koffi"]) assert.ok(bundled.includes(dependency));
  assert.ok(files.some(file => file.path === "dist/contracts/schemas.json"));
  await writeFile(join(temp, "package.json"), JSON.stringify({ name: "agent-titration-package-test", version: "1.0.0", private: true }));
  await run(process.execPath, [npm, "install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", join(temp, filename)], options);
  await Promise.all(["agent-titration.cmd", "agent-titration-mcp.cmd"].map(name => access(join(temp, "node_modules", ".bin", name))));
}

async function verifyNative() {
  const { stdout } = await run(process.execPath, ["-e", `
    const requireInstalled = require('node:module').createRequire(process.argv[1]);
    const native = requireInstalled('koffi');
    const { SerialPort } = requireInstalled('serialport');
    SerialPort.list().then(() => console.log(JSON.stringify({ size: native.sizeof('uint32_t'),
      locations: ['koffi', 'serialport'].map(name => requireInstalled.resolve(name)) })));
  `, join(installed, "package.json")], options);
  const verified = JSON.parse(stdout);
  assert.equal(verified.size, 4);
  for (const location of verified.locations) {
    const own = relative(installed, location);
    assert.ok(own && !own.startsWith("..") && !isAbsolute(own));
  }
}

const callCli = async (...args) => JSON.parse((await run(process.execPath, [cli, ...args, "--runtime", runtime], options)).stdout);
async function serviceReady(service) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline && service.exitCode === null) {
    let status;
    try { status = await callCli("service", "status"); } catch {}
    if (status?.value?.data?.capabilities?.task_submit) return status.value.service_instance_id;
    await delay(150);
  }
  throw new Error("已安装服务未开放任务受理。");
}

async function readSkillExample() {
  const path = join(installed, "dsh/skills/at-lab/SKILL.md");
  const guide = await readFile(path, "utf8");
  assert.match(guide, /^---\r?\nname: at-lab\r?\ndescription: [^\r\n]+\r?\n---/);
  for (const [, link] of guide.matchAll(/\]\(([^)]+)\)/g)) {
    const target = resolve(dirname(path), link);
    assert.ok(!relative(installed, target).startsWith("..") && !isAbsolute(relative(installed, target)));
    await access(target);
  }
  const example = /```json\s+([^\x60]+)```/.exec(guide);
  assert.ok(example, "操作指南需要可执行的计划示例");
  return JSON.parse(example[1]);
}

async function verifyEntrypoints() {
  assert.equal((await callCli("init")).status, "initialized");
  const control = join(temp, "service-control.mjs");
  await writeFile(control, `import { pathToFileURL } from 'node:url';
    process.on('message', () => process.emit('SIGINT'));
    const { runCli } = await import(pathToFileURL(process.argv[2]));
    process.exitCode = await runCli(process.argv.slice(3));
    process.disconnect();
`);
  const service = spawn(process.execPath, [control, cli, "service", "run", "--runtime", runtime], { ...options, stdio: ["ignore", "inherit", "inherit", "ipc"] });
  const stopped = once(service, "close");
  const client = new Client({ name: "at-installed-smoke", version: "1" });
  try {
    const service_instance_id = await serviceReady(service);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [mcp, "--runtime", runtime], cwd: temp, stderr: "inherit" }));
    const plan = await readSkillExample();
    const preview = await client.callTool({ name: "execute_moves", arguments: plan });
    assert.equal(preview.isError, false);
    assert.equal(JSON.parse(preview.content[0].text).return_reason, "preview");
    const reply = await client.callTool({ name: "execute_moves", arguments: { ...plan, service_instance_id, confirm: true, mock: true } });
    assert.equal(reply.isError, false);
    const completed = JSON.parse(reply.content[0].text).value.data;
    assert.equal(completed.status, "succeeded");
    const queried = await callCli("task", "status", "--task-id", completed.task_id);
    assert.equal(queried.value.data.status, "succeeded");
  } finally {
    try { await client.close(); }
    finally {
      if (service.connected) service.send("stop");
      const timeout = setTimeout(() => service.kill(), 15000);
      try { assert.equal((await stopped)[0], 0); }
      finally { clearTimeout(timeout); }
    }
  }
}

try {
  await install();
  await verifyNative();
  await verifyEntrypoints();
  console.log("离线包验收通过。已安装 CLI、MCP、串口和 Koffi 可用，at-lab 示例预览及模拟成功。");
} finally {
  const target = resolve(temp);
  assert.equal(dirname(target), parent);
  assert.ok(basename(target).startsWith("at-package-"));
  await rm(target, { recursive: true, force: true });
}
