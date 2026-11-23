import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [sdkManifest, temp, runtime, service_instance_id] = process.argv.slice(2);
const installedRequire = createRequire(join(temp, "package.json"));

async function verifyDshHost(client) {
  const sdk = createRequire(sdkManifest);
  const { Context } = await import(pathToFileURL(sdk.resolve("@deepseek-ai/cordis")));
  const host = await import(pathToFileURL(installedRequire.resolve("agent-titration")));
  const ctx = new Context();
  const fiber = ctx.plugin(host, { runtime_directory: runtime });
  await fiber.await();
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
    const preview = await lab.previewChanges(edit);
    assert.equal(preview.ok, true);
    assert.deepEqual((await tool("edit_lab_data", edit)).value.value.data, preview.value.value.data);
    const committed = await lab.commitChanges({ ...edit, service_instance_id });
    assert.equal(committed.value.value.data.status, "succeeded");
    const conflict = await lab.previewChanges(edit);
    assert.equal(conflict.value.status, 409);
    assert.deepEqual((await tool("edit_lab_data", edit)).value.value.error, conflict.value.value.error);
    const batch = { section: "batches", expected_version: 0, id: randomUUID(),
      value: { drug_id: randomUUID(), concentration: null, prepared_on: null, notes: null } };
    const invalid = { ...edit, changes: [batch] };
    const rejected = await lab.previewChanges(invalid);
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
    const query = { section: "drugs", id };
    const current = await lab.query(query);
    assert.equal(current.value.value.data.items[0].name, "导入后");
    assert.deepEqual((await tool("query_lab_data", query)).value.value.data, current.value.value.data);
  } finally {
    await fiber.dispose();
  }
  assert.equal(ctx.get("labData"), undefined);
  console.log("已安装 Host 通过 Cordis 挂载与卸载，六项操作及 MCP 结果核对通过。");
}

const client = new Client({ name: "at-host-package-test", version: "1" });
try {
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [installedRequire.resolve("agent-titration/mcp"), "--runtime", runtime], cwd: temp, stderr: "inherit" }));
  await verifyDshHost(client);
} finally {
  await client.close();
}
