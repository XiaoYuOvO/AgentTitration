import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { verifyPanel } from "./test-dsh-panel.mjs";

const [sdkManifest, temp, runtime, service_instance_id] = process.argv.slice(2);
const installedRequire = createRequire(join(temp, "package.json"));

async function mountPanel(ctx, sdk, row) {
  const peer = "@deepseek-ai/dsh-typert-protocol";
  const destination = join(temp, "node_modules", peer);
  await mkdir(dirname(destination), { recursive: true });
  await symlink(dirname(sdk.resolve(peer + "/package.json")), destination, "junction");
  const installed = async name => import(pathToFileURL(installedRequire.resolve(name)));
  const registry = await import(pathToFileURL(sdk.resolve("@deepseek-ai/dsh-typert-registry")));
  const gateway = await import(pathToFileURL(sdk.resolve("@deepseek-ai/dsh-api-gateway")));
  const { TYPERT } = await installed("agent-titration/typert");
  const { TYPERT_REMOTE } = await installed("agent-titration/remote");
  const registryFiber = ctx.plugin(registry.default);
  await registryFiber.await();
  const gatewayFiber = ctx.plugin(gateway.default, {});
  await gatewayFiber.await();
  const contribution = ctx.plugin({ inject: ["typert"], apply(owner) { owner.typert.register(TYPERT); } });
  await contribution.await();
  const service = ctx.plugin(await installed(row.name));
  await service.await();
  const invoke = async (method, input) => {
    const original = await ctx.get("typertGateway", true).invoke({ namespace: "labData", method, args: { input } });
    const descriptor = TYPERT_REMOTE.descriptors.find(entry => entry.method === method);
    const decoded = descriptor.result.decode ? descriptor.result.decode(original) : descriptor.result.create().parse(original);
    assert.deepEqual(decoded, original);
    if (decoded.value.bytes) {
      const attachments = [];
      const envelope = descriptor.result.encode(decoded, (bytes, path) => { attachments.push({ bytes, path }); return null; });
      assert.equal(envelope.value.bytes, null);
      assert.deepEqual(attachments, [{ bytes: decoded.value.bytes, path: ["value", "bytes"] }]);
    }
    return decoded;
  };
  return { invoke, async close() {
    try {
      await service.dispose();
      await assert.rejects(invoke("query", { section: "drugs" }), { code: "gateway/service-unavailable" });
    } finally {
      for (const fiber of [contribution, gatewayFiber, registryFiber]) await fiber.dispose();
    }
  } };
}

async function verifyDshHost(client) {
  const sdk = createRequire(sdkManifest);
  const { Context } = await import(pathToFileURL(sdk.resolve("@deepseek-ai/cordis")));
  const host = await import(pathToFileURL(installedRequire.resolve("agent-titration")));
  const ctx = new Context();
  const { applyEntryPatches, entryListSchema } = await import(pathToFileURL(sdk.resolve("@deepseek-ai/cordis-plugin-include")));
  const { interpolate } = await import(pathToFileURL(sdk.resolve("@deepseek-ai/cordis-plugin-loader")));
  const yaml = sdk("js-yaml");
  const manifestPath = installedRequire.resolve("agent-titration/package.json");
  const manifest = installedRequire(manifestPath);
  let entries = [];
  for (const file of manifest.dsh.bundle.patch) {
    const source = await readFile(new URL(file, pathToFileURL(manifestPath)), "utf8");
    entries = applyEntryPatches(entries, yaml.load(source, { schema: entryListSchema }), message => assert.fail(message));
  }
  process.env.AGENT_TITRATION_RUNTIME_DIRECTORY = runtime;
  process.env.DSH_HOME = join(temp, "dsh-home");
  const loaderContext = { baseUrl: pathToFileURL(manifestPath).href };
  const hostRow = entries.find(row => row.name === manifest.name);
  const fiber = ctx.plugin(host, interpolate(loaderContext, hostRow.config));
  await fiber.await();
  const panel = await mountPanel(ctx, sdk, entries.find(row => row.name === "agent-titration/host-remote"));
  try {
    const lab = ctx.get("labData", true);
    const tool = async (name, args) => {
      const reply = await client.callTool({ name, arguments: args });
      return { ok: !reply.isError, value: JSON.parse(reply.content[0].text) };
    };
    const id = randomUUID();
    const change = { section: "drugs", id, expected_version: 0, value: { name: "Host 验收", cas_number: null, description: null } };
    const audit = { reason: "包验收", authorization_source: "测试" };
    const edit = { ...audit, changes: [change] };
    const preview = await panel.invoke("previewChanges", edit);
    assert.equal(preview.ok, true);
    assert.deepEqual((await tool("edit_lab_data", edit)).value.value.data, preview.value.value.data);
    const committed = await panel.invoke("commitChanges", { ...edit, service_instance_id });
    assert.equal(committed.value.value.data.status, "succeeded");
    const conflict = await panel.invoke("previewChanges", edit);
    assert.equal(conflict.value.status, 409);
    assert.deepEqual((await tool("edit_lab_data", edit)).value.value.error, conflict.value.value.error);
    const batch = { section: "batches", expected_version: 0, id: randomUUID(),
      value: { drug_id: randomUUID(), concentration: null, prepared_on: null, notes: null } };
    const invalid = { ...edit, changes: [batch] };
    const rejected = await panel.invoke("previewChanges", invalid);
    assert.equal(rejected.value.status, 422);
    assert.deepEqual((await tool("edit_lab_data", invalid)).value.value.error, rejected.value.value.error);
    const output = join(temp, "host-catalog.json");
    assert.equal((await lab.exportData({ service_instance_id, format: "json", scope: ["drugs"], output_path: output })).ok, true);
    const doc = JSON.parse(await readFile(output, "utf8"));
    doc.data.drugs.find(drug => drug.drug_id === id).name = "导入后";
    await writeFile(output, JSON.stringify(doc));
    const file = { ...audit, input_path: output, format: "json" };
    assert.equal((await lab.previewImport(file)).ok, true);
    assert.equal((await lab.commitImport({ ...file, service_instance_id })).ok, true);
    for (const format of ["json", "xlsx"]) {
      const exported = await panel.invoke("exportData", { service_instance_id, format, scope: ["drugs"] });
      assert.equal(exported.ok, true);
      assert.ok(exported.value.bytes instanceof Uint8Array);
      const bytes = Buffer.from(exported.value.bytes);
      assert.equal(bytes.byteLength, exported.value.value.data.result.byte_length);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), exported.value.value.data.result.sha256);
      let edited;
      if (format === "json") {
        const document = JSON.parse(bytes.toString("utf8"));
        document.data.drugs.find(drug => drug.drug_id === id).name = "JSON 字节导入";
        edited = Buffer.from(JSON.stringify(document));
      } else {
        const book = new (createRequire(manifestPath)("exceljs").Workbook)();
        await book.xlsx.load(bytes);
        const sheet = book.getWorksheet("drugs");
        sheet.eachRow(row => { if (row.getCell(1).value === id) row.getCell(3).value = "XLSX 字节导入"; });
        edited = Buffer.from(await book.xlsx.writeBuffer());
      }
      const input = { ...audit, content_base64: edited.toString("base64"), format };
      assert.equal((await panel.invoke("previewImport", input)).ok, true);
      assert.equal((await panel.invoke("commitImport", { ...input, service_instance_id })).ok, true);
      const after = await panel.invoke("query", { section: "drugs", id });
      assert.equal(after.value.value.data.items[0].name, format === "json" ? "JSON 字节导入" : "XLSX 字节导入");
    }
    const malformed = await lab.previewImport({ ...audit, content_base64: "eA=!", format: "json" });
    assert.equal(malformed.value.code, "INVALID_IMPORT_FILE");
    const query = { section: "drugs", id };
    const current = await panel.invoke("query", query);
    const extraPath = await panel.invoke("exportData", { service_instance_id, format: "json", scope: ["drugs"], output_path: output });
    assert.ok(extraPath.value.error.issues.some(issue => issue.path === "/output_path"));
    assert.equal((await panel.invoke("query", { section: "drugs", id: 12 })).ok, false);
    assert.equal(current.value.value.data.items[0].name, "XLSX 字节导入");
    assert.deepEqual((await tool("query_lab_data", query)).value.value.data, current.value.value.data);
    const more = Array.from({ length: 10 }, (_, n) => ({ ...change, id: randomUUID(), value: { ...change.value, name: "分页 " + n } }));
    assert.equal((await lab.commitChanges({ ...audit, changes: more, service_instance_id })).ok, true);
    await verifyPanel({ sdk, clientEntry: installedRequire.resolve("agent-titration/client"), invoke: panel.invoke });
  } finally {
    try { await panel.close(); } finally { await fiber.dispose(); }
  }
  assert.equal(ctx.get("labData"), undefined);
  console.log("已安装 Host 和 Gateway 完成六项 Remote 调用，结果、字节附件、字段错误和卸载均已核对。");
  const preset = entries.find(row => row.name === "@deepseek-ai/dsh-agent-preset");
  assert.equal(preset.config.id, "agent-titration");
  await verifyPreset({ ctx, sdk, loaderContext, interpolate, rows: preset.config.plugins, client });
}

async function verifyPreset({ ctx, sdk, loaderContext, interpolate, rows, client }) {
  const fibers = [];
  async function mount(name, config) {
    const plugin = await import(pathToFileURL(sdk.resolve(name)));
    const fiber = ctx.plugin(plugin.default ?? plugin, config);
    fibers.push(fiber);
    await fiber.await();
  }
  let taskId;
  const prefix = "mcp__at_lab__";
  try {
    for (const name of ["@deepseek-ai/dsh-system-prompt", "@deepseek-ai/dsh-tools", "@deepseek-ai/dsh-skill"]) await mount(name, {});
    const skill = rows.find(row => row.name === "@deepseek-ai/dsh-skill-filesystem");
    await mount(skill.name, interpolate(loaderContext, skill.config));
    const loaded = await ctx.get("skills", true).get("at-lab", { cwd: temp });
    assert.ok(loaded.content.includes("experiment_plan"));
    const example = JSON.parse(/```json\s+([^`]+)```/.exec(loaded.content)[1]);
    const mcp = rows.find(row => row.name === "@deepseek-ai/dsh-mcp-client");
    const config = interpolate(loaderContext, mcp.config);
    assert.equal(config.command, process.execPath);
    assert.deepEqual(config.args, [installedRequire.resolve("agent-titration/mcp"), "--runtime", runtime, "--experiment"]);
    await mount(mcp.name, config);
    const tools = ctx.get("tools", true);
    async function call(name, input) {
      const deadline = Date.now() + 5000;
      while (!tools.get(prefix + name) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
      const tool = tools.get(prefix + name);
      assert.ok(tool, name);
      const reply = await tool.execute(input, { signal: AbortSignal.timeout(15000) });
      assert.ok(!reply.isError, reply.content[0].text);
      return JSON.parse(reply.content[0].text);
    }
    await call("experiment_plan", example);
    const name = "安装验收短等待";
    const saved = await call("experiment_plan", { ...example, operation: "save", name, notes: "验证正式预设的草稿与模拟运行" });
    const selected = { name, revision: saved.revision };
    assert.equal((await call("query_experiment_plans", { name })).revision, saved.revision);
    await call("get_experiment_capabilities", { area: "execution" });
    assert.equal((await call("preflight_experiment_draft", selected)).ready, true);
    const submitted = await call("run_experiment_draft", selected);
    assert.equal(submitted.simulated, true);
    taskId = submitted.task_id;
    assert.equal((await call("analyze_experiment_run", { task_id: taskId, wait_seconds: 5 })).status, "succeeded");
    await fibers.pop().dispose();
    assert.equal(tools.get(prefix + "experiment_plan"), undefined);
  } finally {
    for (const fiber of fibers.reverse()) await fiber.dispose();
  }
  const queried = await client.callTool({ name: "get_execution_status", arguments: { task_id: taskId, wait_timeout_ms: 3000 } });
  assert.equal(JSON.parse(queried.content[0].text).value.data.status, "succeeded");
  console.log("DSH 已发现 at-lab 并通过预设工具受理模拟任务，卸载后仍可查询终态。");
}

const client = new Client({ name: "at-host-package-test", version: "1" });
try {
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [installedRequire.resolve("agent-titration/mcp"), "--runtime", runtime], cwd: temp, stderr: "inherit" }));
  await verifyDshHost(client);
} finally {
  await client.close();
}
