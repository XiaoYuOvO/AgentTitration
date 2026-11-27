import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { access, copyFile, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { release as osRelease, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const run = promisify(execFile);
const npm = process.env.npm_execpath;
const parent = resolve(tmpdir());
if (process.platform !== "win32" || process.arch !== "x64") throw new Error("上位机包验收需要 Windows x64。");
if (!npm || !isAbsolute(npm)) throw new Error("请通过 npm run test:package 运行验收。");

const [hostFlag, sdkManifest, releaseFlag, ...extra] = process.argv.slice(2);
const release = releaseFlag === "--release";
if (hostFlag !== undefined && (hostFlag !== "--dsh-host" || !sdkManifest || !isAbsolute(sdkManifest) || (releaseFlag !== undefined && !release) || extra.length)) {
  throw new Error("Host 验收使用 --dsh-host <已安装 DSH 的 package.json 绝对路径> [--release]。");
}

const temp = await mkdtemp(join(parent, "at-package-"));
const runtime = join(temp, "runtime");
const installed = join(temp, "node_modules", "agent-titration");
const options = { cwd: temp, windowsHide: true, timeout: 180000, maxBuffer: 16 * 1024 * 1024 };
const installedRequire = createRequire(join(temp, "package.json"));
const buildParent = join(root, "artifacts");
if (release) await mkdir(buildParent, { recursive: true });
const source = release ? await mkdtemp(join(buildParent, "release-build-")) : root;
const entry = name => installedRequire.resolve(`agent-titration/${name}`);

async function buildReleaseSource() {
  const git = (...args) => run("git", args, { ...options, cwd: root });
  const commit = (await git("rev-parse", "HEAD")).stdout.trim();
  const archive = join(temp, "source.tar");
  await git("archive", "--format=tar", "--output", archive, commit);
  await run("tar", ["-xf", archive, "-C", source], options);
  assert.deepEqual(await readFile(join(source, "package-lock.json")), await readFile(join(root, "package-lock.json")));
  const locked = JSON.parse(await readFile(join(source, "package-lock.json"), "utf8")).packages;
  const dependencies = join(root, "node_modules");
  const installedTree = JSON.parse(await readFile(join(dependencies, ".package-lock.json"), "utf8")).packages;
  for (const [path, pkg] of Object.entries(installedTree)) {
    assert.equal(pkg.integrity, locked[path]?.integrity, "安装依赖与锁文件不符 " + path);
    assert.equal(pkg.version, locked[path]?.version, "安装版本与锁文件不符 " + path);
  }
  await cp(dependencies, join(source, "node_modules"), { recursive: true });
  await run(process.execPath, [npm, "run", "generate"], { ...options, cwd: source });
  return commit;
}

async function install() {
  const { stdout } = await run(process.execPath, [npm, "pack", "--json", "--ignore-scripts", "--pack-destination", temp], { ...options, cwd: source });
  const [{ filename, bundled, files }] = JSON.parse(stdout);
  assert.equal(filename, basename(filename));
  for (const dependency of ["serialport", "koffi"]) assert.ok(bundled.includes(dependency));
  assert.ok(files.some(file => file.path === "dist/contracts/schemas.json"));
  await writeFile(join(temp, "package.json"), JSON.stringify({ name: "agent-titration-package-test", version: "1.0.0", private: true }));
  await run(process.execPath, [npm, "install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", join(temp, filename)], options);
  await Promise.all(["agent-titration.cmd", "agent-titration-mcp.cmd"].map(name => access(join(temp, "node_modules", ".bin", name))));
  const manifest = installedRequire("agent-titration/package.json");
  for (const name of ["service", "mcp", "cli", "contracts"]) await access(join(installed, manifest.exports[`./${name}`].types));
  assert.equal(entry("cli"), join(installed, manifest.bin["agent-titration"]));
  assert.equal(entry("mcp"), join(installed, manifest.bin["agent-titration-mcp"]));
  return filename;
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

const cmd = join(process.env.SystemRoot, "System32", "cmd.exe");
const shimArgs = (name, ...args) => ["/d", "/c", `.\\node_modules\\.bin\\${name}.cmd`, ...args, "--runtime", "runtime"];
const callCli = async (...args) => JSON.parse((await run(process.execPath, [entry("cli"), ...args, "--runtime", runtime], options)).stdout);
async function serviceReady(service) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline && service.exitCode === null) {
    let status;
    try { status = JSON.parse((await run(cmd, shimArgs("agent-titration", "service", "status"), options)).stdout); } catch {}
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
  if (sdkManifest) {
    const configPath = join(runtime, "config/service.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    config.limits.page_default = 9;
    config.limits.page_max = 45;
    await writeFile(configPath, JSON.stringify(config));
  }
  const control = join(temp, "service-control.mjs");
  await writeFile(control, `import { runService } from "agent-titration/service";
    import { RuntimeServiceCode } from "agent-titration/contracts";
    const stop = new AbortController();
    process.on("message", () => stop.abort());
    const result = await runService(process.argv[2], stop.signal);
    process.exitCode = result.code === RuntimeServiceCode.Ok ? 0 : 1;
    process.disconnect();
`);
  const service = spawn(process.execPath, [control, runtime], { ...options, stdio: ["ignore", "inherit", "inherit", "ipc"] });
  const stopped = once(service, "close");
  const client = new Client({ name: "at-installed-smoke", version: "1" });
  try {
    const service_instance_id = await serviceReady(service);
    await assert.rejects(run(process.execPath, [entry("service"), "--runtime", runtime], options), error =>
      error.code === 1 && JSON.parse(error.stdout).code === "occupied");
    await client.connect(new StdioClientTransport({ command: cmd, args: shimArgs("agent-titration-mcp"), cwd: temp, stderr: "inherit" }));
    if (sdkManifest) {
      const test = join(source, "scripts/test-dsh-host.mjs");
      const host = await run(process.execPath, [test, sdkManifest, temp, runtime, service_instance_id], options);
      process.stdout.write(host.stdout);
    }
    const example = await readSkillExample();
    assert.equal(example.operation, "preview");
    const plan = { move_list: example.move_list };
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

async function publishRelease(filename, commit) {
  const manifest = installedRequire("agent-titration/package.json");
  const sdk = createRequire(sdkManifest);
  const { DiscoverySchema, SchemaVersion } = await import(pathToFileURL(entry("contracts")));
  const bytes = await readFile(join(temp, filename));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const releases = join(root, "artifacts/releases");
  await mkdir(releases, { recursive: true });
  const stage = await mkdtemp(join(releases, ".stage-"));
  const target = join(releases, manifest.name + "-" + commit.slice(0, 12) + "-" + basename(stage).slice(7));
  try {
    await copyFile(join(temp, filename), join(stage, filename));
    assert.equal(createHash("sha256").update(await readFile(join(stage, filename))).digest("hex"), sha256);
    const report = { name: manifest.name, version: manifest.version, git_commit: commit,
      build: { os: process.platform, os_release: osRelease(), arch: process.arch, node: process.version, npm: (await run(process.execPath, [npm, "--version"], options)).stdout.trim() },
      node_range: manifest.engines.node, dsh_version: sdk("@deepseek-ai/dsh/package.json").version,
      api_version: DiscoverySchema.properties.api_version.const, protocol_version: DiscoverySchema.properties.protocol_version.const,
      journal_schema_version: SchemaVersion.const, artifact: { filename, byte_length: bytes.length, sha256 },
      verified: ["离线安装和两条命令入口", "串口和 Koffi 原生模块加载", "模拟服务独占和任务执行", "DSH Host、Remote 和面板组件", "preset、skill、MCP 工具加载和卸载"] };
    await writeFile(join(stage, "manifest.json"), JSON.stringify(report, null, 2) + "\n");
    await rename(stage, target);
    console.log("上位机分发包和验收清单已保存到 " + target);
  } finally {
    assert.equal(dirname(stage), releases);
    await rm(stage, { recursive: true, force: true });
  }
}

try {
  const commit = release ? await buildReleaseSource() : null;
  const filename = await install();
  await verifyNative();
  await verifyEntrypoints();
  if (release) await publishRelease(filename, commit);
  console.log("离线包验收通过。已安装 CLI、MCP、串口和 Koffi 可用，at-lab 示例预览及模拟成功。");
} finally {
  const target = resolve(temp);
  assert.equal(dirname(target), parent);
  assert.ok(basename(target).startsWith("at-package-"));
  if (release) {
    assert.equal(dirname(source), buildParent);
    assert.ok(basename(source).startsWith("release-build-"));
    await rm(source, { recursive: true, force: true });
  }
  await rm(target, { recursive: true, force: true });
}
