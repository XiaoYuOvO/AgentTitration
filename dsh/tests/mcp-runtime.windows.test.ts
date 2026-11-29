import ExcelJS from "exceljs";
import { activeJournalRecords } from "../../shared-service/tests/fixtures/journal-records.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Static, TObject } from "@sinclair/typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiErrorCode, RequestStatus } from "../../contracts/src/runtime.js";
import { CleanSkipBasisKind } from "../../contracts/src/liquid-path.js";
import { ActionType } from "../../contracts/src/plan.js";
import { SourceContainerKind } from "../../contracts/src/sources.js";
import { ServiceConfigSchema } from "../../contracts/src/service-config.js";
import { SimulationSnapshotSchema } from "../../contracts/src/simulation-snapshot.js";
import { SimulationLiquidResetRecordSchema } from "../../contracts/src/simulation-liquid-reset.js";
import { DropwiseStage, StartupStage } from "../../contracts/src/action-progress.js";
import { Board, NativeOperation } from "../../contracts/src/device.js";
import { StartupLifecycleOperation, StartupLifecycleRecordSchema } from "../../contracts/src/startup-lifecycle-commit.js";
import { TaskStatus } from "../../contracts/src/task-state.js";
import { CleanStage } from "../../contracts/src/action-subprogress.js";
import { DeviceListResponseSchema, LayoutResponseSchema, VisionModelListResponseSchema, VisionModelResponseSchema, VisionProjectResponseSchema, VisionProjectPreviewResponseSchema, RequestResponseSchema, ServiceResponseSchema, TaskResponseSchema, ApiWriteResponseSchema, TaskLogsResponseSchema } from "../../contracts/src/service-http.js";
import { ConfigResponseSchema, VisionCapabilitiesResponseSchema, VisionProjectListResponseSchema, LabImportPreviewResponseSchema, LabChangesPreviewResponseSchema, CatalogResponseSchema, LabDataSchemaResponseSchema, ReconciliationListResponseSchema, ReconciliationResponseSchema } from "../../contracts/src/service-http.js";
import { labDataSchemas, LabDataSchemaName } from "../../contracts/src/lab-data.js";
import { LabFileFormat, LabExportDocumentSchema, LabExportReceiptSchema, LabExportRecordSchema } from "../../contracts/src/lab-data-export.js";
import { LabCommitRecordSchema } from "../../contracts/src/lab-data-commit.js";
import { HistoricalEffectDisposition, ReconciliationBasis, ReconciliationItemKind, ReconciliationStatus } from "../../contracts/src/reconciliation-query.js";
import { JournalEventType, SendIntentRecordSchema } from "../../contracts/src/journal-schema.js";
import { createValidator } from "../../contracts/src/validation.js";
import { FileStatus, RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../shared-service/src/ports/platform.js";
import { WindowsRuntimeOwnership } from "../../shared-service/src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeFileSession } from "../../shared-service/src/infrastructure/platform/runtime-file-session.js";
import { PublishedJournalReader } from "../../shared-service/src/infrastructure/persistence/published-journal-reader.js";
import { McpDetail, McpDiagnosticSection, McpLabDataSection, McpToolName, McpVisionProjectMode } from "../src/mcp/schemas.js";
import { callMcp, createMcpRuntime } from "./fixtures/mcp-runtime.js";
import { deviceDiagnostics } from "../src/mcp/device-diagnostics.js";
import type { McpRuntime } from "./fixtures/mcp-runtime.js";
import { launchSimulatedVision, stageTitrationRuntime } from "../../shared-service/tests/fixtures/runtime-titration.js";

function envelope<S extends TObject>(body: Record<string, unknown>, schema: S): Static<S> {
  const checked = createValidator(schema)(body["value"]);
  if (!checked.valid) throw new Error("MCP response did not match its public Schema.");
  return checked.value;
}
function retainedTask(body: Record<string, unknown>) {
  const { data, ...response } = envelope(body, TaskResponseSchema);
  if (data && "pruned" in data) throw new Error("Expected a retained task.");
  return { ...response, data };
}
async function ready(client: Client) {
  await expect.poll(async () => envelope((await callMcp(client, McpToolName.GetLabDiagnostics)).body, ServiceResponseSchema).data,
    { timeout: 15000, interval: 100 }).toMatchObject({ capabilities: { task_submit: true } });
}
async function lowerImportLimit(env: McpRuntime, instance: string) {
  const path = join(env.runtime, "config/service.json"), config = JSON.parse(await readFile(path, "utf8"));
  config.limits.import_records = 1;
  await writeFile(path, JSON.stringify(config));
  expect((await env.runCli(["config", "reload", "--expected-config-revision", "1", "--service-instance-id", instance])).code).toBe(0);
}
async function persisted(runtime: string, task_id?: string) {
  const config = createValidator(ServiceConfigSchema)(JSON.parse(await readFile(join(runtime, "config/service.json"), "utf8")));
  const snapshot = createValidator(SimulationSnapshotSchema)(JSON.parse(await readFile(join(runtime, "config/simulation.json"), "utf8")));
  if (!config.valid || !snapshot.valid) throw new Error("Invalid initialized runtime configuration.");
  const ownership = new WindowsRuntimeOwnership(), acquired = await ownership.acquire(runtime);
  if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error("Service did not release runtime ownership.");
  const session = await startRuntimeFileSession({ ownership, lease: acquired.lease,
    worker_entry: new URL("../../dist/shared-service/src/infrastructure/platform/file-session-worker.js", import.meta.url) });
  if (session.status !== FileStatus.Ok) throw new Error("Read session unavailable.");
  try {
    const reader = new PublishedJournalReader(session.value, 3);
    const loaded = await reader.read(); expect(loaded.status).toBe("verified_prefix");
    if (!loaded.publication) throw new Error("Publication unavailable.");
    const records: unknown[] = await activeJournalRecords(runtime, loaded.publication.generation, session.value);
    const reset_records = records.flatMap(record => { const checked = createValidator(SimulationLiquidResetRecordSchema)(record); return checked.valid ? [checked.value] : []; });
    const intents = records.flatMap(record => { const checked = createValidator(SendIntentRecordSchema)(record); return checked.valid ? [checked.value] : []; });
    const startup_records = records.flatMap(record => { const checked = createValidator(StartupLifecycleRecordSchema)(record); return checked.valid ? [checked.value] : []; });
    const lab_records = records.flatMap(record => { const checked = createValidator(LabCommitRecordSchema)(record); return checked.valid ? [checked.value] : []; });
    const exports = records.flatMap(record => { const checked = createValidator(LabExportRecordSchema)(record); return checked.valid ? [checked.value] : []; });
    return { exports, lab_records, task: task_id ? reader.readTask(task_id) : null, device: reader.readDevice(config.value.data.simulation_device_id), reset_records, intents, startup_records,
      inventories: snapshot.value.sources.map(source => reader.readInventory(source.source_id)),
      inventory: reader.readInventory(snapshot.value.bindings.uv_pump), water_inventory: reader.readInventory(snapshot.value.bindings.valve_water),
      clean_inventory: reader.readInventory(snapshot.value.bindings.syringe_clean),
      drug_inventory: reader.readInventory(snapshot.value.sources.find(source => source.kind === SourceContainerKind.Grid && source.grid.x === 0 && source.grid.y === 0)!.source_id) };
  } finally {
    expect((await session.value.shutdown()).status).toBe(FileStatus.Ok);
    expect((await ownership.release(acquired.lease)).status).toBe(RuntimeReleaseStatus.Released);
  }
}
function taskId(body: Record<string, unknown>) {
  const response = envelope(body, ApiWriteResponseSchema);
  expect(response.request_registered).toBe(true);
  if (!response.data?.task_id) throw new Error("Accepted task identity missing.");
  return response.data.task_id;
}
async function taskLogs(client: Client, task_id: string, limit = 1, cursor?: string) {
  const result = await callMcp(client, McpToolName.GetExecutionStatus, { task_id, detail: McpDetail.Logs, limit, ...(cursor ? { cursor } : {}) });
  expect(result.result.isError).toBe(false); expect(result.body).toMatchObject({ task_id });
  const page = envelope(result.body, TaskLogsResponseSchema).data;
  if (!page) throw new Error("MCP task log page unavailable.");
  expect(page.items.every(item => item.task_id === task_id)).toBe(true);
  return page;
}
async function allTaskLogs(client: Client, task_id: string) {
  const first = await taskLogs(client, task_id, 200), items = [...first.items]; let cursor = first.next_cursor;
  while (cursor !== null) { const page = await taskLogs(client, task_id, 200, cursor); items.push(...page.items); cursor = page.next_cursor; }
  return { ...first, items, next_cursor: null };
}
const wait_plan = { move_list: [{ action: ActionType.Wait, seconds: 0.01 }] };
const uv_plan = { move_list: [{ action: ActionType.Uv, volume_ml: 0.00875 }] };

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("MCP通过正式独立服务执行与恢复", () => {
  let runtime: McpRuntime | undefined;
  beforeEach(async () => { runtime = await createMcpRuntime(); }, 60000);
  afterEach(async () => { await runtime?.close(); }, 30000);
  function current() { if (!runtime) throw new Error("Runtime fixture missing."); return runtime; }
  it("在同一计划中按序执行 UV、等待和第二次 UV，分别结算两次输送", async () => {
    const env = current(), run = await env.start(undefined, { delayed_motion: false });
    const client = await env.connect();
    await ready(client);
    const initial = JSON.parse(await readFile(join(env.runtime, "data/inventory.json"), "utf8"));
    const inventory = initial.inventories.map((row: { source_id: string }) => ({ ...row, remaining_ml: null, reserved_ml: "0" }));
    const physical = async () => envelope((await callMcp(client, McpToolName.QueryLabData, { section: McpLabDataSection.Inventory })).body, CatalogResponseSchema).data;
    expect((await physical())?.items).toEqual(inventory);
    const reply = await callMcp(client, McpToolName.ExecuteMoves, {
      service_instance_id: run.found.service_instance_id, confirm: true,
      move_list: [...uv_plan.move_list, ...wait_plan.move_list, ...uv_plan.move_list],
    });
    expect(reply.result.isError).toBe(false);
    const task = retainedTask(reply.body).data;
    expect(task).toMatchObject({ status: TaskStatus.Succeeded, budgets: [
      { action_index: 0, used_steps: "500", reserved_steps: "0" },
      { action_index: 2, used_steps: "500", reserved_steps: "0" },
    ] });
    if (!task) throw new Error("Missing completed task.");
    expect((await physical())?.items).toEqual(inventory);
    const entry = await env.runCli(["data", "get", "--section", "inventory", "--id", inventory[0].source_id]);
    expect(entry.code).toBe(0);
    expect(envelope(JSON.parse(entry.text), CatalogResponseSchema).data?.items).toEqual([inventory[0]]);
    await env.stop(run);
    const saved = await persisted(env.runtime, task.task_id);
    expect(saved.task?.value.budgets).toEqual(task.budgets);
    expect(saved.inventory?.value.remaining).toEqual({ numerator: "99982500", denominator: "1" });
    expect(saved.device?.value.resources.UV.position).toMatchObject({ value: 1000 });
  }, 90000);
  it("现场 JSON 导入预览按字段合并并保留实时库存，重叠修改指向文件路径", async () => {
    const env = current(), first = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const common = { reason: "核对导入", authorization_source: "测试" };
    const edit = async (changes: unknown[]) => envelope((await callMcp(client, McpToolName.EditLabData,
      { ...common, changes, mode: "commit", service_instance_id: first.found.service_instance_id })).body, ApiWriteResponseSchema).data?.status;
    const drug = { section: LabDataSchemaName.Drugs, id: randomUUID(), expected_version: 0, value: { name: "导出原值", cas_number: null, description: null } };
    expect(await edit([drug])).toBe("succeeded");
    const output = join(env.runtime, "baseline.json"), scope = [LabDataSchemaName.Drugs, LabDataSchemaName.Layout, LabDataSchemaName.Inventory];
    expect((await callMcp(client, McpToolName.ExportLabData, { format: "json", scope, output_path: output,
      service_instance_id: first.found.service_instance_id })).result.isError).toBe(false);
    const original = JSON.parse(await readFile(output, "utf8"));
    const { schema_version: _schema, layout_id, version, ...geometry } = structuredClone(original.data.layout);
    geometry.targets[0].x = 12;
    expect(await edit([{ ...drug, expected_version: 1, value: { ...drug.value, name: "现场值" } },
      { section: LabDataSchemaName.Layout, id: layout_id, expected_layout_version: version, value: geometry },
      { section: LabDataSchemaName.Inventory, action: LabDataSchemaName.Count, source_id: original.data.inventory[0].source_id,
        expected_inventory_version: 1, volume_ml: 1, observation: "读数" }])).toBe("succeeded");
    const tokens = JSON.parse(await readFile(join(env.runtime, "credentials/access.json"), "utf8"));
    const headers = { authorization: "Bearer " + tokens.entries.management.token, "content-type": "application/json" };
    const url = "http://127.0.0.1:" + first.found.port + "/v1/lab-data/imports/preview";
    const preview = async (fields: object) => {
      const result = await fetch(url, { method: "POST", headers, body: JSON.stringify({ format: "json", ...common, ...fields }) });
      return { status: result.status, body: await result.json() };
    };
    expect(await preview({ document: original })).toMatchObject({ status: 200, body: { data: { paths: [], changes: [] } } });
    const document = structuredClone(original);
    document.data.drugs[0].description = "文件说明";
    document.data.layout.targets = [{ ...document.data.layout.targets[0], y: 15 }];
    const valid = await preview({ document });
    expect(valid).toMatchObject({ status: 200, body: { data: { paths: ["/document/data/drugs/0/description", "/document/data/layout/targets/0/y"],
      changes: [{ expected_version: 2, record: { name: "现场值", description: "文件说明" } }, { expected_version: version + 1 }] } } });
    const layout = envelope({ value: valid.body }, LabImportPreviewResponseSchema).data!.changes[1]!;
    if (layout.section !== LabDataSchemaName.Layout) throw new Error("缺少布局候选。");
    expect(layout.record.targets).toHaveLength(geometry.targets.length);
    expect(layout.record.targets[0]).toMatchObject({ x: 12, y: 15 });
    document.data.drugs[0].name = "覆盖现场值";
    expect(await preview({ document })).toMatchObject({ status: 409, body: { error: { details: { path: "/document/data/drugs/0/name" } } } });
    const altered = structuredClone(original);
    altered.data.inventory[0].version++;
    expect(await preview({ document: altered })).toMatchObject({ status: 422 });
    expect(await preview({ document: { ...original, scope: [LabDataSchemaName.Drugs] } })).toMatchObject({ status: 422 });
    expect(await preview({ changes: [{ ...drug, id: randomUUID() }] })).toMatchObject({ status: 200 });
    const liveDrug = envelope((await callMcp(client, McpToolName.QueryLabData, { section: McpLabDataSection.Drugs, id: drug.id })).body, CatalogResponseSchema);
    expect(liveDrug.data?.items).toMatchObject([{ version: 2, description: null }]);
    const commit = async (request_id: string, fields: object) => {
      const response = await fetch(url.replace("/imports/preview", "/imports"), { method: "POST", headers,
        body: JSON.stringify({ format: "json", ...common, service_instance_id: first.found.service_instance_id, request_id, ...fields }) });
      return { status: response.status, body: await response.json() };
    };
    expect(await commit(randomUUID(), { document })).toMatchObject({ status: 409, body: { request_registered: false,
      error: { details: { path: "/document/data/drugs/0/name" } } } });
    expect(await commit(randomUUID(), { document: original })).toMatchObject({ status: 202, body: { data: { result: { changed_count: 0 } } } });
    expect(await edit([{ ...drug, expected_version: 2, value: { ...drug.value, name: "预览后修改" } }])).toBe("succeeded");
    document.data.drugs[0].name = original.data.drugs[0].name;
    const request_id = randomUUID(), submitted = await commit(request_id, { document });
    expect(submitted).toMatchObject({ status: 202, body: { data: { status: "succeeded", result: { export_id: original.export_id, changed_count: 2 } } } });
    document.data.inventory = [];
    await lowerImportLimit(env, first.found.service_instance_id);
    expect(await commit(randomUUID(), { document })).toMatchObject({ status: 422, body: { request_registered: false } });
    expect(await commit(request_id, { document })).toEqual(submitted);
    expect(await commit(request_id, { document, reason: "不同授权事项" })).toMatchObject({ status: 409, body: { error: { code: ApiErrorCode.RequestConflict } } });
    expect(await commit(randomUUID(), { changes: [{ ...drug, id: randomUUID() }] })).toMatchObject({ status: 202, body: { data: { result: { export_id: null, changed_count: 1 } } } });
    const saved = envelope((await callMcp(client, McpToolName.QueryLabData, { section: McpLabDataSection.Drugs, id: drug.id })).body, CatalogResponseSchema);
    expect(saved.data?.items).toMatchObject([{ version: 4, name: "预览后修改", description: "文件说明" }]);
    await env.stop(first);
  }, 60000);
  it("现场数据导出支持超过普通消息上限的文件并执行配置的记录上限", async () => {
    const env = current(), catalogPath = join(env.runtime, "data/catalog.json"), configPath = join(env.runtime, "config/service.json");
    const catalog = JSON.parse(await readFile(catalogPath, "utf8")), config = JSON.parse(await readFile(configPath, "utf8"));
    const value = { name: "试剂", cas_number: null, description: "x".repeat(4000) };
    catalog.drugs = Array.from({ length: 230 }, () => ({ ...value, drug_id: randomUUID(), version: 1 }));
    config.limits.import_records = 260;
    await writeFile(catalogPath, JSON.stringify(catalog));
    await writeFile(configPath, JSON.stringify(config));
    const run = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const added = await callMcp(client, McpToolName.EditLabData, { mode: "commit", service_instance_id: run.found.service_instance_id, reason: "补录药品",
      authorization_source: "测试", changes: Array.from({ length: 30 }, () => ({ section: LabDataSchemaName.Drugs, id: randomUUID(), expected_version: 0, value })) });
    expect(envelope(added.body, ApiWriteResponseSchema).data?.status).toBe("succeeded");
    const credentials = JSON.parse(await readFile(join(env.runtime, "credentials/access.json"), "utf8"));
    const headers = { Authorization: "Bearer " + credentials.entries.management.token, "content-type": "application/json" };
    const url = "http://127.0.0.1:" + run.found.port + "/v1/lab-data/exports";
    const submit = (scope: LabDataSchemaName[]) => fetch(url, { method: "POST", headers,
      body: JSON.stringify({ scope, format: "json", request_id: randomUUID(), service_instance_id: run.found.service_instance_id }) });
    expect((await submit([LabDataSchemaName.Drugs, LabDataSchemaName.Layout])).status).toBe(422);
    const created = await submit([LabDataSchemaName.Drugs]);
    const receipt = createValidator(LabExportReceiptSchema)(envelope({ value: await created.json() }, ApiWriteResponseSchema).data?.result);
    if (!receipt.valid) throw new Error("大文件导出回执无效。");
    expect(receipt.value.byte_length).toBeGreaterThan(1_048_576);
    const bytes = Buffer.from(await (await fetch(url + "/" + receipt.value.export_id, { headers })).arrayBuffer());
    expect(bytes.length).toBe(receipt.value.byte_length);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(receipt.value.sha256);
    const document = JSON.parse(bytes.toString("utf8"));
    expect(document.data.drugs).toHaveLength(260);
    document.data.drugs[0].name = "导入新值";
    const preview = await fetch("http://127.0.0.1:" + run.found.port + "/v1/lab-data/imports/preview", { method: "POST", headers,
      body: JSON.stringify({ format: "json", document, reason: "核对大文件", authorization_source: "测试" }) });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ data: { paths: ["/document/data/drugs/0/name"], changes: [{ record: { name: "导入新值" } }] } });
    const output = join(env.runtime, "client-export.json"), request_id = randomUUID();
    const options = { format: "json", scope: [LabDataSchemaName.Drugs], output_path: output, service_instance_id: run.found.service_instance_id, request_id };
    const exported = await callMcp(client, McpToolName.ExportLabData, options);
    expect(exported.result.isError).toBe(false);
    expect(exported.body.output_path).toBe(output);
    const reference = createValidator(LabExportReceiptSchema)(envelope(exported.body, ApiWriteResponseSchema).data?.result);
    if (!reference.valid) throw new Error("MCP 导出回执无效。");
    const file = await readFile(output);
    expect(file.length).toBeGreaterThan(1_048_576);
    expect(createHash("sha256").update(file).digest("hex")).toBe(reference.value.sha256);
    expect((await callMcp(client, McpToolName.ExportLabData, options)).body).toEqual(exported.body);
    const cliPath = join(env.runtime, "management-export.json");
    const command = ["data", "export", "--scope", "drugs", "--format", "json", "--output", cliPath,
      "--service-instance-id", run.found.service_instance_id, "--request-id", randomUUID()];
    const cli = await env.runCli(command);
    expect(cli.code).toBe(0);
    const completed = JSON.parse(cli.text);
    expect(completed.output_path).toBe(cliPath);
    expect(createHash("sha256").update(await readFile(cliPath)).digest("hex")).toBe(completed.value.data.result.sha256);
    await writeFile(cliPath, "保留已有编辑");
    const collision = await env.runCli(command);
    expect(collision.code).toBe(1);
    expect(JSON.parse(collision.text)).toMatchObject({ file_error: "OUTPUT_CONFLICT", value: { data: { result: completed.value.data.result } } });
    expect(await readFile(cliPath, "utf8")).toBe("保留已有编辑");
    for (const row of document.data.drugs) row.name = "批量更新";
    const importPath = join(env.runtime, "bulk-import.json");
    await writeFile(importPath, JSON.stringify(document));
    const fileArgs = { format: "json", input_path: importPath, reason: "批量导入", authorization_source: "测试" };
    const proposed = await callMcp(client, McpToolName.ImportLabData, fileArgs);
    expect(proposed.result.isError).toBe(false);
    expect(envelope(proposed.body, LabImportPreviewResponseSchema).data?.changes).toHaveLength(260);
    const commandImport = ["data", "import", "--format", "json", "--input", importPath, "--reason", "批量导入", "--authorization-source", "测试",
      "--mode", "commit", "--service-instance-id", run.found.service_instance_id, "--request-id", randomUUID()];
    const completedImport = await env.runCli(commandImport);
    expect(completedImport.code).toBe(0);
    expect(JSON.parse(completedImport.text)).toMatchObject({ value: { data: { status: "succeeded", result: { changed_count: 260 } } } });
    const repeated = await env.runCli(commandImport);
    expect(repeated.code).toBe(0);
    expect(JSON.parse(repeated.text).value).toEqual(JSON.parse(completedImport.text).value);
    await writeFile(importPath, JSON.stringify({ changes: [{ section: LabDataSchemaName.Drugs, id: randomUUID(), expected_version: 0, value }] }));
    const submitted = await callMcp(client, McpToolName.ImportLabData, { ...fileArgs, mode: "commit", service_instance_id: run.found.service_instance_id });
    expect(submitted.result.isError).toBe(false);
    expect(envelope(submitted.body, ApiWriteResponseSchema).data?.result).toMatchObject({ changed_count: 1, export_id: null });
    await writeFile(importPath, "{");
    const invalid = await callMcp(client, McpToolName.ImportLabData, fileArgs);
    expect(invalid.body).toMatchObject({ code: "INVALID_IMPORT_FILE", request_id: null });
    expect(await readFile(importPath, "utf8")).toBe("{");
    await env.stop(run);
    const restart = await env.start(undefined, { delayed_motion: false }), after = await env.connect();
    await ready(after);
    const saved = envelope((await callMcp(after, McpToolName.QueryLabData, { section: McpLabDataSection.Drugs, id: document.data.drugs[259].drug_id })).body, CatalogResponseSchema);
    expect(saved.data?.items).toMatchObject([{ name: "批量更新", version: 2 }]);
    await env.stop(restart);
  }, 60000);
  it("管理 CLI 打开配置的编辑器，回车后导入；取消或替换基线时保留文件", async () => {
    const env = current(), configPath = join(env.runtime, "config/service.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    config.editors = { xlsx_executable: process.execPath, xlsx_args: ["-e", "require('node:fs').writeFileSync(process.argv[1]+'.opened',process.argv[1])", "--"] };
    await writeFile(configPath, JSON.stringify(config));
    const run = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    async function open(name: string) {
      const output = join(env.runtime, name + ".xlsx"), request_id = randomUUID();
      const editor = env.interactiveCli(["data", "edit", "--scope", "drugs", "--output", output, "--service-instance-id", run.found.service_instance_id,
        "--reason", "修改目录", "--authorization-source", "测试", "--request-id", request_id]);
      await expect.poll(() => readFile(output + ".opened", "utf8").catch(() => ""), { interval: 10 }).toBe(output);
      return { editor, output, request_id };
    }
    const first = await open("第一次 编辑"), book = new ExcelJS.Workbook();
    await book.xlsx.readFile(first.output);
    const drug = randomUUID(); book.getWorksheet("drugs")!.addRow([drug, 0, "编辑器新药品"]);
    await book.xlsx.writeFile(first.output);
    first.editor.child.stdin!.end("\n");
    const saved = await first.editor.result;
    expect(saved.code).toBe(0);
    expect(saved.errors).toContain(first.output);
    expect(JSON.parse(saved.text)).toMatchObject({ request_id: first.request_id, input_path: first.output, value: { data: { result: { changed_count: 1 } } } });
    const read = await callMcp(client, McpToolName.QueryLabData, { section: McpLabDataSection.Drugs, id: drug });
    expect(envelope(read.body, CatalogResponseSchema).data?.items).toMatchObject([{ name: "编辑器新药品", version: 1 }]);
    const swapped = await open("替换");
    await writeFile(swapped.output, await readFile(first.output));
    swapped.editor.child.stdin!.end("\n");
    const refused = await swapped.editor.result;
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.text)).toMatchObject({ input_path: swapped.output, value: { request_registered: false, error: { code: ApiErrorCode.PreconditionFailed } } });
    const cancelled = await open("取消"); cancelled.editor.child.stdin!.end();
    expect(JSON.parse((await cancelled.editor.result).text)).toMatchObject({ code: "CANCELLED", input_path: cancelled.output });
    expect((await readFile(cancelled.output)).length).toBeGreaterThan(0);
    await env.stop(run);
  }, 60000);
  it("XLSX 导入复核真实工作簿、定位冲突并原子提交，另存后按业务内容重试", async () => {
    const env = current(), run = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const service_instance_id = run.found.service_instance_id, audit = { reason: "核对工作簿", authorization_source: "集成测试" };
    const drug = { section: LabDataSchemaName.Drugs, id: randomUUID(), expected_version: 0, value: { name: "导出药品", cas_number: null, description: null } };
    const edit = async (change: typeof drug) => envelope((await callMcp(client, McpToolName.EditLabData,
      { ...audit, changes: [change], mode: "commit", service_instance_id })).body, ApiWriteResponseSchema).data?.status;
    expect(await edit(drug)).toBe("succeeded");
    const output_path = join(env.runtime, "编辑.xlsx");
    const exported = await callMcp(client, McpToolName.ExportLabData, { format: "xlsx", scope: ["drugs", "batches", "sources", "inventory", "layout"],
      service_instance_id, output_path });
    expect(exported.result.isError).toBe(false);
    const tokens = JSON.parse(await readFile(join(env.runtime, "credentials/access.json"), "utf8"));
    const book = new ExcelJS.Workbook(); await book.xlsx.readFile(output_path);
    const post = async (request_id?: string) => {
      const metadata = { ...audit, ...(request_id ? { service_instance_id, request_id } : {}) };
      const response = await fetch("http://127.0.0.1:" + run.found.port + "/v1/lab-data/imports" + (request_id ? "" : "/preview"), {
        method: "POST", headers: { authorization: "Bearer " + tokens.entries.management.token,
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "x-at-import": Buffer.from(JSON.stringify(metadata)).toString("base64url") }, body: await book.xlsx.writeBuffer() });
      return { status: response.status, body: await response.json() };
    };
    expect(await post()).toMatchObject({ status: 200, body: { data: { paths: [], changes: [] } } });
    const drugs = book.getWorksheet("drugs")!, inventory = book.getWorksheet("inventory")!;
    drugs.getCell("C1").value = "description"; drugs.getCell("E1").value = "name";
    drugs.getCell("C2").value = { formula: "1+1" };
    expect(await post()).toMatchObject({ status: 422, body: { error: { details: { sheet: "drugs", row: 2, column: "C", path: "/document/data/drugs/0/description" } } } });
    drugs.getCell("C2").value = null;
    drugs.getCell("E2").value = "文件药品"; drugs.addRow([null, null, null, "0001", "新增药品"]);
    expect(await edit({ ...drug, expected_version: 1, value: { ...drug.value, name: "现场更新" } })).toBe("succeeded");
    expect(await post(randomUUID())).toMatchObject({ status: 409, body: { request_registered: false,
      error: { details: { sheet: "drugs", row: 2, column: "E", path: "/document/data/drugs/0/name" } } } });
    drugs.getCell("E2").value = drug.value.name;
    book.getWorksheet("targets")!.getCell("B2").value = 12;
    const original = inventory.getCell("E2").value;
    inventory.getCell("E2").value = 55;
    expect(await post()).toMatchObject({ status: 422, body: { error: { details: { sheet: "inventory", row: 2, column: "E" } } } });
    inventory.getCell("E2").value = original;
    inventory.getCell("F2").value = "count"; inventory.getCell("G2").value = 1; inventory.getCell("H2").value = "盘点读数";
    const preview = await post();
    expect(preview.status).toBe(200);
    const { changes, paths } = envelope({ value: preview.body }, LabImportPreviewResponseSchema).data!;
    expect(changes).toHaveLength(3);
    const added = changes.find(c => c.section === LabDataSchemaName.Drugs)!;
    expect(added).toMatchObject({ expected_version: 0, record: { name: "新增药品", cas_number: "0001" } });
    await book.xlsx.writeFile(output_path);
    const importFile = { input_path: output_path, format: "xlsx", ...audit };
    const mcp = await callMcp(client, McpToolName.ImportLabData, importFile);
    expect(mcp.result.isError).toBe(false);
    const mcpPreview = envelope(mcp.body, LabImportPreviewResponseSchema).data!;
    expect(mcpPreview.paths).toEqual(paths);
    expect(mcpPreview.changes).toMatchObject(changes.map(change => change.section === LabDataSchemaName.Inventory
      ? { ...change, record: { ...change.record, evidence_ids: [expect.any(String)] } } : change));
    const key = randomUUID();
    const cli = await env.runCli(["data", "import", "--format", "xlsx", "--input", output_path, "--reason", audit.reason,
      "--authorization-source", audit.authorization_source, "--mode", "commit", "--request-id", key, "--service-instance-id", service_instance_id]);
    expect(cli.code).toBe(0);
    const saved = await post(key);
    expect(JSON.parse(cli.text).value).toEqual(saved.body);
    expect(saved).toMatchObject({ status: 202, body: { data: { status: "succeeded", result: { changed_count: 3 } } } });
    book.creator = "另存工作簿";
    expect(await post(key)).toEqual(saved);
    const found = envelope((await callMcp(client, McpToolName.QueryLabData, { section: McpLabDataSection.Drugs, id: added.id })).body, CatalogResponseSchema);
    expect(found.data?.items).toMatchObject([{ version: 1, name: "新增药品" }]);
    drugs.getCell("E2").value = { formula: "1+1" };
    await book.xlsx.writeFile(output_path);
    const rejected = await callMcp(client, McpToolName.ImportLabData, { ...importFile, service_instance_id, mode: "commit" });
    expect(rejected.result.isError).toBe(true);
    expect(rejected.body).toMatchObject({ value: { request_registered: false, error: { details: { sheet: "drugs", row: 2, column: "E" } } } });
    drugs.getCell("E2").value = drug.value.name;
    await lowerImportLimit(env, service_instance_id);
    expect(await post(randomUUID())).toMatchObject({ status: 422, body: { request_registered: false } });
    expect(await post(key)).toEqual(saved);
    drugs.getCell("E2").value = "另一次修改";
    expect(await post(key)).toMatchObject({ status: 409, body: { error: { code: ApiErrorCode.RequestConflict } } });
    await env.stop(run);
  }, 60000);
  it("管理端与 MCP 导出 XLSX 并绑定独立 JSON 基线，重启后按登记校验下载", async () => {
    const env = current(), run = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const output = join(env.runtime, "现场.xlsx"), scope = ["sources", "layout", "inventory"];
    const args = { format: "xlsx", scope, output_path: output, service_instance_id: run.found.service_instance_id, request_id: randomUUID() };
    const first = await callMcp(client, McpToolName.ExportLabData, args);
    expect(first.result.isError).toBe(false);
    const checked = createValidator(LabExportReceiptSchema)(envelope(first.body, ApiWriteResponseSchema).data?.result);
    if (!checked.valid || checked.value.format !== LabFileFormat.Xlsx) throw new Error("工作簿回执无效。");
    const ref = checked.value, path = join(env.runtime, "artifacts/exports", ref.export_id);
    const baseline = await readFile(path + ".json"), document = JSON.parse(baseline.toString("utf8"));
    expect(ref.baseline).toEqual({ byte_length: baseline.length, sha256: createHash("sha256").update(baseline).digest("hex") });
    const book = new ExcelJS.Workbook(); await book.xlsx.readFile(output);
    expect(book.worksheets.map(sheet => sheet.name)).toEqual(["meta", "drugs", "batches", "sources", "inventory", "targets", "camera_positions", "waste_positions", "bindings"]);
    expect(book.getWorksheet("drugs")!.rowCount).toBe(1);
    expect(book.getWorksheet("targets")!.getCell("A2").value).toBe(document.data.layout.targets[0].tube_id);
    expect(book.getWorksheet("sources")!.getCell("H2").value).toBe(document.data.sources[0].active);
    expect(book.getWorksheet("inventory")!.getCell("F2").value).toBe("keep");
    expect((await callMcp(client, McpToolName.ExportLabData, args)).body).toEqual(first.body);
    const cli = await env.runCli(["data", "export", "--format", "xlsx", "--scope", "drugs", "--output", join(env.runtime, "模板.xlsx"),
      "--service-instance-id", run.found.service_instance_id]);
    expect(cli.code).toBe(0);
    await env.stop(run);
    const next = await env.start(run.found.service_instance_id, { delayed_motion: false });
    const tokens = JSON.parse(await readFile(join(env.runtime, "credentials/access.json"), "utf8"));
    const headers = { authorization: "Bearer " + tokens.entries.management.token, "content-type": "application/json" };
    const url = "http://127.0.0.1:" + next.found.port + "/v1/lab-data";
    const download = () => fetch(url + "/exports/" + ref.export_id, { headers });
    const response = await download();
    expect(response.headers.get("content-type")).toContain("officedocument.spreadsheetml.sheet");
    expect(response.headers.get("content-disposition")).toContain(ref.export_id + ".xlsx");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(await readFile(output));
    const preview = () => fetch(url + "/imports/preview", { method: "POST", headers, body: JSON.stringify({ format: "json", document,
      reason: "核对基线", authorization_source: "测试" }) });
    expect((await preview()).status).toBe(200);
    await writeFile(path + ".json", "损坏");
    expect((await preview()).status).toBe(503);
    await writeFile(path + ".xlsx", "损坏");
    expect((await download()).status).toBe(503);
    await env.stop(next);
  }, 60000);
  it("管理端轮换和撤销用途凭据，重复请求复用回执并在重启后生效", async () => {
    const env = current(), first = await env.start(undefined, { delayed_motion: false });
    await ready(await env.connect());
    const credentials = () => readFile(join(env.runtime, "credentials/access.json"), "utf8").then(text => JSON.parse(text).entries);
    const original = await credentials(), request_id = randomUUID();
    const url = (port: number) => "http://127.0.0.1:" + port + "/v1";
    const headers = (token: string) => ({ authorization: "Bearer " + token, "content-type": "application/json" });
    const status = async (port: number, token: string) => (await fetch(url(port) + "/service", { headers: headers(token) })).status;
    const command = (operation: string, purpose: string, version: string, id = randomUUID()) => env.runCli(["credentials", operation,
      "--purpose", purpose, "--expected-credential-version", version, "--request-id", id, "--service-instance-id", first.found.service_instance_id]);
    const denied = await fetch(url(first.found.port) + "/credentials/mcp/rotate", { method: "POST", headers: headers(original.mcp.token),
      body: JSON.stringify({ service_instance_id: first.found.service_instance_id, request_id, expected_credential_version: 1 }) });
    expect(denied.status).toBe(403);
    const rotated = await command("rotate", "mcp", "1", request_id);
    expect(rotated.code).toBe(0);
    const record = envelope(JSON.parse(rotated.text), ApiWriteResponseSchema).data;
    expect(record?.result).toEqual({ purpose: "mcp", credential_version: 2, status: "active" });
    expect(envelope(JSON.parse((await command("rotate", "mcp", "1", request_id)).text), ApiWriteResponseSchema).data).toEqual(record);
    expect(envelope(JSON.parse((await command("rotate", "mcp", "1")).text), ApiWriteResponseSchema)).toMatchObject({
      request_registered: false, error: { code: ApiErrorCode.PreconditionFailed } });
    const next = await credentials();
    expect(next.management.token === original.management.token && next.vision.token === original.vision.token).toBe(true);
    expect(await status(first.found.port, original.mcp.token)).toBe(401);
    expect(await status(first.found.port, next.mcp.token)).toBe(200);
    expect((await command("revoke", "mcp", "2")).code).toBe(0);
    expect((await credentials()).mcp).toMatchObject({ token: null, credential_version: 3, status: "revoked" });
    expect(await status(first.found.port, next.mcp.token)).toBe(401);
    expect((await command("rotate", "management", "1")).code).toBe(0);
    expect(await status(first.found.port, original.management.token)).toBe(401);
    await env.stop(first);
    const second = await env.start(first.found.service_instance_id, { delayed_motion: false });
    expect(await status(second.found.port, next.mcp.token)).toBe(401);
    expect(await status(second.found.port, (await credentials()).management.token)).toBe(200);
    await env.stop(second);
  }, 60000);
  it("按范围导出现场 JSON，核对持久化登记、权限及重启后的原件摘要", async () => {
    const env = current(), first = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const credentials = JSON.parse(await readFile(join(env.runtime, "credentials/access.json"), "utf8"));
    const headers = { Authorization: "Bearer " + credentials.entries.management.token, "content-type": "application/json" };
    const endpoint = (port: number) => "http://127.0.0.1:" + port + "/v1/lab-data/exports";
    const url = endpoint(first.found.port), request = { service_instance_id: first.found.service_instance_id, request_id: randomUUID(), format: "json",
      scope: [LabDataSchemaName.Layout, LabDataSchemaName.Inventory, LabDataSchemaName.Drugs] };
    const post = async (input: typeof request) => fetch(url, { method: "POST", headers, body: JSON.stringify(input) });
    expect((await post({ ...request, scope: [] })).status).toBe(400);
    const created = await post(request);
    expect(created.status).toBe(202);
    const readResult = async (response: Response) => envelope({ value: await response.json() }, ApiWriteResponseSchema).data?.result;
    const receipt = createValidator(LabExportReceiptSchema)(await readResult(created));
    if (!receipt.valid) throw new Error("导出回执无效。");
    const ref = receipt.value, path = "/" + ref.export_id;
    expect(await readResult(await post({ ...request, scope: request.scope.toReversed() }))).toEqual(ref);
    expect((await fetch(url + path, { headers: { Authorization: "Bearer " + credentials.entries.vision.token } })).status).toBe(403);
    expect((await fetch(url + "/" + randomUUID(), { headers })).status).toBe(404);
    const response = await fetch(url + path, { headers }), original = Buffer.from(await response.arrayBuffer());
    expect(response.status).toBe(200);
    expect([original.length, createHash("sha256").update(original).digest("hex")]).toEqual([ref.byte_length, ref.sha256]);
    const checked = createValidator(LabExportDocumentSchema)(JSON.parse(original.toString("utf8")));
    if (!checked.valid) throw new Error("导出文档无效。");
    expect(Object.keys(checked.value.data).sort()).toEqual(["drugs", "inventory", "layout"]);
    expect(checked.value.data.drugs).toEqual([]);
    expect(checked.value.data.layout?.layout_id).toBeTruthy();
    expect(checked.value.data.inventory?.[0]).toMatchObject({ version: 1, knowledge: "unknown", remaining: null });
    const edit = await callMcp(client, McpToolName.EditLabData, { mode: "commit", service_instance_id: first.found.service_instance_id,
      reason: "检查导出基线", authorization_source: "测试", changes: [{ section: LabDataSchemaName.Drugs, id: randomUUID(),
        expected_version: 0, value: { name: "新药品", cas_number: null, description: null } }] });
    expect(envelope(edit.body, ApiWriteResponseSchema).data?.status).toBe("succeeded");
    await env.stop(first);
    expect((await persisted(env.runtime)).exports.map(event => event.payload)).toEqual([ref]);
    const second = await env.start(first.found.service_instance_id, { delayed_motion: false }), download = endpoint(second.found.port) + path;
    expect(Buffer.from(await (await fetch(download, { headers })).arrayBuffer())).toEqual(original);
    const corrupt = Buffer.from(original); corrupt[0] = 32;
    await writeFile(join(env.runtime, "artifacts/exports", ref.export_id + ".json"), corrupt);
    expect((await fetch(download, { headers })).status).toBe(503);
    await env.stop(second);
  }, 60000);
  it("现场换批复核来源和库存版本，同组新批次及绝对余额经重启可查", async () => {
    const env = current(), first = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const edit = (changes: unknown[], request_id?: string) => callMcp(client, McpToolName.EditLabData, { changes, reason: "更换溶液", authorization_source: "测试",
      ...(request_id && { mode: "commit", service_instance_id: first.found.service_instance_id, request_id }) });
    const drug = { section: LabDataSchemaName.Drugs, id: randomUUID(), expected_version: 0, value: { name: "试剂", cas_number: null, description: null } };
    const batch = { section: LabDataSchemaName.Batches, id: randomUUID(), expected_version: 0, value: { drug_id: drug.id, concentration: null, prepared_on: null, notes: null } };
    const source = { section: LabDataSchemaName.Sources, id: randomUUID(), expected_version: 0,
      value: { kind: SourceContainerKind.Grid, grid: { x: 1, y: 2 }, batch_id: batch.id, capacity_ml: 1, active: true } };
    expect(envelope((await edit([source, batch, drug], randomUUID())).body, ApiWriteResponseSchema).data?.status).toBe("succeeded");
    const next = { ...batch, id: randomUUID() }, replace = { section: LabDataSchemaName.Inventory, action: LabDataSchemaName.ReplaceBatch,
      source_id: source.id, expected_source_version: 1, expected_inventory_version: 1, new_batch: next.id, volume_ml: 0.5, observation: "已更换容器内容" };
    expect((await edit([{ ...replace, new_batch: batch.id }], randomUUID())).body).toMatchObject({ status: 422 });
    expect((await edit([{ ...replace, expected_source_version: 2 }, next], randomUUID())).body).toMatchObject({ status: 409 });
    expect((await edit([{ ...replace, expected_inventory_version: 2 }, next], randomUUID())).body).toMatchObject({ status: 409 });
    expect((await edit([{ ...replace, volume_ml: 2 }, next], randomUUID())).body).toMatchObject({ status: 422 });
    const request = randomUUID(), receipt = envelope((await edit([replace, next], request)).body, ApiWriteResponseSchema);
    expect(receipt.data).toMatchObject({ status: "succeeded", result: { changes: [
      { record: { version: 2 }, adjustment: { new_batch: next.id } }, { record: { batch_id: next.id } }, { record: { batch_id: next.id, version: 2 } }] } });
    expect(envelope((await edit([{ ...replace, new_batch: next.id.toUpperCase() }, next], request)).body, ApiWriteResponseSchema)).toEqual(receipt);
    const last = { ...batch, id: randomUUID() }, operation = { ...replace, expected_source_version: 2, expected_inventory_version: 2, new_batch: last.id, volume_ml: 0 };
    const move = { ...source, expected_version: 2, value: { ...source.value, batch_id: next.id, grid: { x: 3, y: 0 } } };
    expect((await edit([source, operation, last])).body).toMatchObject({ status: 409 });
    expect((await edit([{ ...move, value: source.value }, operation, last])).body).toMatchObject({ status: 422 });
    expect(envelope((await edit([move, operation, last], randomUUID())).body, ApiWriteResponseSchema).data).toMatchObject({
      status: "succeeded", result: { changes: [{ record: { batch_id: last.id, version: 3 } }, { record: { version: 3 } }, { record: { batch_id: last.id } }] } });
    await env.stop(first);
    const saved = await persisted(env.runtime);
    expect(saved.lab_records.map(row => row.payload.changes.length)).toEqual([3, 3, 3]);
    const second = await env.start(first.found.service_instance_id, { delayed_motion: false }), fresh = await env.connect();
    const read = async (section: McpLabDataSection) => envelope((await callMcp(fresh, McpToolName.QueryLabData, { section, id: source.id })).body, CatalogResponseSchema).data?.items;
    expect(await read(McpLabDataSection.Sources)).toMatchObject([{ version: 3, batch_id: last.id, grid: move.value.grid }]);
    expect(await read(McpLabDataSection.Inventory)).toMatchObject([{ version: 3, remaining_ml: "0", basis: "operator_declared" }]);
    await env.stop(second);
  }, 60000);
  it("现场盘点与同批补充精确结算、去重并恢复现场依据", async () => {
    const env = current(), first = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const source = { section: LabDataSchemaName.Sources, id: randomUUID(), expected_version: 0,
      value: { kind: SourceContainerKind.Fixed, grid: null, batch_id: null, capacity_ml: 0.5, active: true } };
    const adjustment = { section: LabDataSchemaName.Inventory, source_id: source.id, expected_inventory_version: 1,
      action: LabDataSchemaName.Count, volume_ml: 0.25, observation: "核对刻度" };
    const edit = (changes: unknown[], request_id?: string) => callMcp(client, McpToolName.EditLabData, { changes, reason: "清点液源", authorization_source: "测试",
      ...(request_id && { mode: "commit", service_instance_id: first.found.service_instance_id, request_id }) });
    const inventory = async (connection: Client) => envelope((await callMcp(connection, McpToolName.QueryLabData,
      { section: McpLabDataSection.Inventory, id: source.id })).body, CatalogResponseSchema).data!.items;
    expect((await edit([{ ...adjustment, action: LabDataSchemaName.Replenish }, source])).body).toMatchObject({ status: 409 });
    expect((await edit([{ ...adjustment, volume_ml: 0.0000001 }, source])).body).toMatchObject({ status: 422 });
    expect(envelope((await edit([adjustment, source])).body, LabChangesPreviewResponseSchema).data?.changes[0]?.record.version).toBe(2);
    expect(envelope((await edit([adjustment, source], randomUUID())).body, ApiWriteResponseSchema).data?.status).toBe("succeeded");
    expect((await edit([adjustment], randomUUID())).body).toMatchObject({ status: 409, value: { request_registered: false } });
    const refill = { ...adjustment, expected_inventory_version: 2, action: LabDataSchemaName.Replenish, volume_ml: 0.250001 };
    expect((await edit([refill], randomUUID())).body).toMatchObject({ status: 422 });
    const changes = [refill, { ...source, expected_version: 1, value: { ...source.value, capacity_ml: 1 } }], request = randomUUID();
    const receipt = envelope((await edit(changes, request)).body, ApiWriteResponseSchema);
    expect(receipt.data?.status).toBe("succeeded");
    expect(envelope((await edit(changes, request)).body, ApiWriteResponseSchema)).toEqual(receipt);
    const last = await inventory(client);
    expect(last).toMatchObject([{ version: 3, basis: "operator_declared", remaining: { numerator: "500001", denominator: "1" }, remaining_ml: "0.500001" }]);
    await env.stop(first);
    const saved = await persisted(env.runtime);
    expect(saved.lab_records).toHaveLength(2);
    const stock = last[0];
    if (!stock || !("evidence_ids" in stock)) throw new Error("现场库存缺少观察证据。");
    expect(saved.lab_records[1]?.payload.changes[0]).toMatchObject({ adjustment: { action: refill.action, volume_ml: refill.volume_ml, observation: refill.observation },
      record: { evidence_ids: stock.evidence_ids } });
    const second = await env.start(first.found.service_instance_id, { delayed_motion: false }), fresh = await env.connect();
    expect(await inventory(fresh)).toEqual(last);
    await env.stop(second);
  }, 60000);
  it("来源创建、交换格位和入口改绑按整组提交，未知库存经重启仍可查询", async () => {
    const env = current(), first = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const query = (connection: Client, section: McpLabDataSection, args: Record<string, unknown> = {}) =>
      callMcp(connection, McpToolName.QueryLabData, { section, ...args });
    const layout = envelope((await query(client, McpLabDataSection.Layout)).body, LayoutResponseSchema).data!.layout;
    const { layout_id, version, schema_version: _schema, ...geometry } = layout;
    const drug = { section: LabDataSchemaName.Drugs, id: randomUUID(), expected_version: 0, value: { name: "试剂", cas_number: null, description: null } };
    const batch = { section: LabDataSchemaName.Batches, id: randomUUID(), expected_version: 0, value: { drug_id: drug.id, prepared_on: null, notes: null, concentration: null } };
    const grid = (x: number) => ({ section: LabDataSchemaName.Sources, id: randomUUID(), expected_version: 0,
      value: { kind: SourceContainerKind.Grid, grid: { x, y: 0 }, batch_id: batch.id, capacity_ml: 1.5, active: true } });
    const a = grid(0), b = grid(1);
    const edit = (changes: unknown[], commit = false) => callMcp(client, McpToolName.EditLabData, { changes, reason: "核对来源", authorization_source: "测试",
      ...(commit && { mode: "commit", service_instance_id: first.found.service_instance_id }) });
    expect((await edit([a])).body).toMatchObject({ status: 422 });
    expect((await edit([{ ...a, value: { ...a.value, capacity_ml: 0.0000001 } }, batch, drug])).body).toMatchObject({ status: 422 });
    expect((await edit([a, grid(0), batch, drug], true)).body).toMatchObject({ status: 422, value: { request_registered: false } });
    expect(envelope((await edit([a, b, batch, drug], true)).body, ApiWriteResponseSchema).data?.status).toBe("succeeded");
    const swap = [{ ...a, expected_version: 1, value: { ...a.value, grid: b.value.grid } },
      { ...b, expected_version: 1, value: { ...b.value, grid: a.value.grid } }];
    expect((await edit(swap.slice(0, 1))).body).toMatchObject({ status: 422 });
    expect(envelope((await edit(swap, true)).body, ApiWriteResponseSchema).data?.status).toBe("succeeded");
    const old = layout.fixed_source_bindings.uv_pump;
    const fixed = { section: LabDataSchemaName.Sources, id: randomUUID(), expected_version: 0,
      value: { kind: SourceContainerKind.Fixed, grid: null, batch_id: null, capacity_ml: null, active: true } };
    const disable = { ...fixed, id: old, expected_version: 1, value: { ...fixed.value, active: false } };
    expect((await edit([disable])).body).toMatchObject({ status: 422 });
    const rebind = { section: LabDataSchemaName.Layout, id: layout_id, expected_layout_version: version,
      value: { ...geometry, fixed_source_bindings: { ...geometry.fixed_source_bindings, uv_pump: fixed.id } } };
    expect(envelope((await edit([rebind, disable, fixed], true)).body, ApiWriteResponseSchema).data?.status).toBe("succeeded");
    const inventory = envelope((await query(client, McpLabDataSection.Inventory, { id: a.id })).body, CatalogResponseSchema);
    expect(inventory.data?.items).toMatchObject([{ source_id: a.id, version: 1, knowledge: "unknown", remaining: null, reserved_ml: "0" }]);
    await env.stop(first);
    const second = await env.start(first.found.service_instance_id, { delayed_motion: false }), fresh = await env.connect();
    expect(envelope((await query(fresh, McpLabDataSection.Inventory, { id: a.id })).body, CatalogResponseSchema).data).toEqual(inventory.data);
    const actual = envelope((await query(fresh, McpLabDataSection.Layout)).body, LayoutResponseSchema).data!;
    expect(actual.layout.fixed_source_bindings.uv_pump).toBe(fixed.id);
    expect(actual.sources.find(source => source.source_id === a.id)).toMatchObject({ version: 2, grid: b.value.grid });
    expect(actual.sources.find(source => source.source_id === old)?.active).toBe(false);
    await env.stop(second);
  }, 60000);
  it("现场布局与药品整组编辑，校验位置和液源引用，重启保留布局及模拟隔离", async () => {
    const env = current(), run = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const physical = (connection: Client, args: Record<string, unknown> = {}) =>
      callMcp(connection, McpToolName.QueryLabData, { section: McpLabDataSection.Layout, ...args });
    const whole = envelope((await physical(client)).body, LayoutResponseSchema).data;
    if (!whole) throw new Error("Missing layout.");
    const { layout_id, schema_version, version, ...value } = whole.layout;
    const simulation = envelope((await callMcp(client, McpToolName.QueryLabLayout)).body, LayoutResponseSchema).data;
    const cursor = envelope((await physical(client, { limit: 1 })).body, LayoutResponseSchema).data?.next_cursor;
    expect(cursor).toBeTruthy();
    const revision = { ...value, source_grid: { ...value.source_grid, origin: { ...value.source_grid.origin, x: value.source_grid.origin.x + 1 } } };
    const layout = { section: LabDataSchemaName.Layout, id: layout_id, expected_layout_version: version, value: revision };
    const drug = { section: LabDataSchemaName.Drugs, id: randomUUID(), expected_version: 0, value: { name: "试剂", cas_number: null, description: null } };
    const edit = (changes: unknown[], args: Record<string, unknown> = {}) =>
      callMcp(client, McpToolName.EditLabData, { changes, reason: "更新布局", authorization_source: "测试", ...args });
    for (const invalid of [{ ...value, camera_positions: [] }, { ...value, waste_positions: [] },
      { ...value, targets: [...value.targets, value.targets[0]] },
      { ...value, fixed_source_bindings: { ...value.fixed_source_bindings, uv_pump: randomUUID() } }]) {
      expect((await edit([{ ...layout, value: invalid }])).body).toMatchObject({ status: 422 });
    }
    expect((await edit([drug, { ...layout, expected_layout_version: version + 1 }], { mode: "commit", service_instance_id: run.found.service_instance_id })).body)
      .toMatchObject({ status: 409, value: { request_registered: false } });
    expect(envelope((await edit([drug, layout])).body, LabChangesPreviewResponseSchema).data?.changes[1]?.record).toMatchObject({ version: version + 1 });
    const result = await edit([drug, layout], { mode: "commit", service_instance_id: run.found.service_instance_id });
    expect(envelope(result.body, ApiWriteResponseSchema).data).toMatchObject({ status: "succeeded" });
    const expected = { ...revision, schema_version, layout_id, version: version + 1 };
    expect(envelope((await physical(client)).body, LayoutResponseSchema).data?.layout).toEqual(expected);
    expect((await physical(client, { cursor })).body).toMatchObject({ status: 400 });
    expect(envelope((await callMcp(client, McpToolName.QueryLabLayout)).body, LayoutResponseSchema).data).toEqual(simulation);
    await env.stop(run);
    const second = await env.start(run.found.service_instance_id, { delayed_motion: false }), fresh = await env.connect();
    expect(envelope((await physical(fresh)).body, LayoutResponseSchema).data?.layout).toEqual(expected);
    await env.stop(second);
  }, 60000);
  it("提交药品批次后可查，重复请求及版本冲突不重复写入，重启后可继续编辑", async () => {
    const env = current(), first = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const drug = { section: LabDataSchemaName.Drugs, id: randomUUID(), expected_version: 0, value: { name: "试剂", cas_number: null, description: null } };
    const batch = { section: LabDataSchemaName.Batches, id: randomUUID(), expected_version: 0,
      value: { drug_id: drug.id, notes: null, concentration: null, prepared_on: null } };
    const body = { changes: [batch, drug], reason: "建立目录", authorization_source: "测试" };
    const args = { mode: "commit", service_instance_id: first.found.service_instance_id, request_id: randomUUID(), ...body };
    const commit = (input: Record<string, unknown>) => callMcp(client, McpToolName.EditLabData, input);
    const result = envelope((await commit(args)).body, ApiWriteResponseSchema);
    expect(result.data).toMatchObject({ status: "succeeded", result: { changes: [{ record: { version: 1 } }, { record: { version: 1 } }] } });
    expect(envelope((await commit(args)).body, ApiWriteResponseSchema)).toEqual(result);
    expect((await commit({ ...args, request_id: randomUUID(), changes: [{ ...drug, id: randomUUID() }, batch] })).body)
      .toMatchObject({ status: 409, value: { request_registered: false } });
    const read = async (connection: Client, section: McpLabDataSection) =>
      envelope((await callMcp(connection, McpToolName.QueryLabData, { section })).body, CatalogResponseSchema).data?.items;
    expect(await read(client, McpLabDataSection.Drugs)).toEqual([{ drug_id: drug.id, version: 1, ...drug.value }]);
    const same = { ...args, request_id: randomUUID(), changes: [{ ...drug, expected_version: 1 }] };
    expect(envelope((await commit(same)).body, ApiWriteResponseSchema).data).toMatchObject({ status: "succeeded" });
    await env.stop(first);
    const saved = await persisted(env.runtime);
    expect(saved.lab_records.map(record => record.payload.changes.length)).toEqual([2]);
    expect(saved.lab_records[0]?.correlation.request_id).toBe(args.request_id);
    const second = await env.start(first.found.service_instance_id, { delayed_motion: false }), fresh = await env.connect();
    await ready(fresh);
    expect(await read(fresh, McpLabDataSection.Batches)).toEqual([{ batch_id: batch.id, version: 1, ...batch.value }]);
    const file = join(env.runtime, "edit.json");
    await writeFile(file, JSON.stringify({ ...body, changes: [{ ...drug, expected_version: 1, value: { ...drug.value, name: "更名" } }] }));
    const cli = await env.runCli(["data", "commit", "--changes", file, "--service-instance-id", second.found.service_instance_id]);
    expect(cli.code).toBe(0);
    expect(await read(fresh, McpLabDataSection.Drugs)).toEqual([{ ...drug.value, drug_id: drug.id, version: 2, name: "更名" }]);
    await env.stop(second);
  }, 60000);
  it("CLI 与 MCP 预览同组药品和批次编辑，版本冲突及无效引用保持目录原值", async () => {
    const env = current(), path = join(env.runtime, "data/catalog.json");
    const catalog = JSON.parse(await readFile(path, "utf8"));
    const fields = { name: "药品", description: null, cas_number: null };
    const existing = { ...fields, drug_id: randomUUID(), version: 2 };
    catalog.drugs = [existing];
    await writeFile(path, JSON.stringify(catalog));
    const run = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    const drug = { section: LabDataSchemaName.Drugs, expected_version: 0, id: randomUUID(), value: fields };
    const batch = { section: LabDataSchemaName.Batches, expected_version: 0, id: randomUUID(),
      value: { drug_id: drug.id.toUpperCase(), concentration: null, prepared_on: null, notes: null } };
    const update = { ...drug, id: existing.drug_id, expected_version: 2, value: { ...fields, name: "新名称" } };
    const body = { changes: [batch, update, drug], reason: "核对目录", authorization_source: "测试" };
    const preview = (changes: unknown[]) => callMcp(client, McpToolName.EditLabData, { ...body, changes });
    const response = await preview(body.changes);
    const view = envelope(response.body, LabChangesPreviewResponseSchema);
    expect(view.data?.changes.map(item => item.record.version)).toEqual([1, 3, 1]);
    expect(view.data?.changes[0]?.record).toMatchObject({ drug_id: drug.id, batch_id: batch.id });
    expect(response.body).toMatchObject({ correlation: { request_id: null } });
    const file = join(env.runtime, "changes.json");
    await writeFile(file, JSON.stringify(body));
    const cli = await env.runCli(["data", "preview", "--changes", file]);
    expect(cli.code).toBe(0);
    expect(envelope(JSON.parse(cli.text), LabChangesPreviewResponseSchema)).toEqual(view);
    expect(envelope((await preview([{ ...update, value: fields }])).body, LabChangesPreviewResponseSchema).data?.changes[0]?.record).toEqual(existing);
    expect((await preview([drug, { ...update, expected_version: 1 }])).body).toMatchObject({ status: 409,
      value: { error: { details: { index: 1, current_version: 2 } } } });
    expect((await preview([batch])).body).toMatchObject({ status: 422, value: { error: { details: { index: 0 } } } });
    expect((await preview([drug, { ...drug, id: drug.id.toUpperCase() }])).body).toMatchObject({ status: 422 });
    const actual = await callMcp(client, McpToolName.QueryLabData, { section: McpLabDataSection.Drugs });
    expect(envelope(actual.body, CatalogResponseSchema).data?.items).toEqual([existing]);
    await env.stop(run);
  }, 60000);
  it("来源目录按身份和游标查询，管理端及 MCP 读取运行目录中的记录", async () => {
    const env = current(), path = join(env.runtime, "data/catalog.json");
    const catalog = JSON.parse(await readFile(path, "utf8"));
    const drug = { drug_id: randomUUID(), version: 1, name: "试剂", cas_number: null, description: null };
    catalog.drugs = [drug];
    await writeFile(path, JSON.stringify(catalog));
    const run = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    const read = async (args: Record<string, unknown>) => envelope((await callMcp(client, McpToolName.QueryLabData, args)).body, CatalogResponseSchema).data;
    const sources = McpLabDataSection.Sources;
    expect(await read({ section: McpLabDataSection.Drugs, id: drug.drug_id.toUpperCase() })).toEqual({
      section: McpLabDataSection.Drugs, items: [drug], next_cursor: null });
    expect(await read({ section: McpLabDataSection.Batches })).toEqual({ section: McpLabDataSection.Batches, items: [], next_cursor: null });
    const first = await read({ section: sources, limit: 1 });
    expect(first?.items).toEqual(catalog.sources.slice(0, 1));
    if (!first?.next_cursor) throw new Error("Missing catalog continuation.");
    expect(await read({ section: sources, cursor: first.next_cursor })).toEqual({ section: sources, items: catalog.sources.slice(1), next_cursor: null });
    const cli = await env.runCli(["data", "get", "--section", sources, "--id", catalog.sources[0].source_id]);
    expect(cli.code).toBe(0);
    expect(envelope(JSON.parse(cli.text), CatalogResponseSchema).data?.items).toEqual(first.items);
    expect((await env.runCli(["data", "get", "--section", sources, "--cursor", first.next_cursor])).code).toBe(1);
    expect((await callMcp(client, McpToolName.QueryLabData, { section: McpLabDataSection.Drugs, cursor: first.next_cursor })).result.isError).toBe(true);
    const credentials = JSON.parse(await readFile(join(env.runtime, "credentials/access.json"), "utf8"));
    const endpoint = "http://127.0.0.1:" + run.found.port + "/v1/lab-data/sources";
    const management = { Authorization: "Bearer " + credentials.entries.management.token };
    expect((await fetch(endpoint + "?id=" + randomUUID(), { headers: management })).status).toBe(404);
    expect((await fetch(endpoint + "?limit=1&id=" + catalog.sources[0].source_id, { headers: management })).status).toBe(400);
    expect((await fetch(endpoint, { headers: { Authorization: "Bearer " + credentials.entries.vision.token } })).status).toBe(403);
    await env.stop(run);
  }, 60000);
  it("MCP 和管理端读取同一实验数据字段契约，校验查询范围与用途", async () => {
    const env = current(), run = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    const credentials = JSON.parse(await readFile(join(env.runtime, "credentials/access.json"), "utf8"));
    const endpoint = "http://127.0.0.1:" + run.found.port + "/v1/lab-data/schema";
    const management = { Authorization: "Bearer " + credentials.entries.management.token };
    for (const name of Object.values(LabDataSchemaName)) {
      const result = await callMcp(client, McpToolName.QueryLabData, { section: McpLabDataSection.Schemas, name });
      expect(result.result.isError).toBe(false);
      const view = envelope(result.body, LabDataSchemaResponseSchema);
      expect(view.data).toEqual({ name, schema: JSON.parse(JSON.stringify(labDataSchemas[name])) });
      const raw = await fetch(endpoint + "?name=" + name, { headers: management });
      expect(raw.status).toBe(200);
      expect(await raw.json()).toEqual(view);
    }
    for (const query of ["", "?name=other", "?name=count&limit=1"]) {
      expect((await fetch(endpoint + query, { headers: management })).status).toBe(400);
    }
    expect((await fetch(endpoint + "?name=count")).status).toBe(401);
    expect((await fetch(endpoint + "?name=count", { headers: { Authorization: "Bearer " + credentials.entries.vision.token } })).status).toBe(403);
    await env.stop(run);
  }, 60000);
  it("现场数据重载调整导入字节与记录上限，既有导出仍可下载", async () => {
    const env = current(), path = join(env.runtime, "config/service.json"), config = JSON.parse(await readFile(path, "utf8"));
    config.limits.import_bytes = 4096;
    await writeFile(path, JSON.stringify(config));
    const run = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const credentials = JSON.parse(await readFile(join(env.runtime, "credentials/access.json"), "utf8"));
    const base = "http://127.0.0.1:" + run.found.port + "/v1/lab-data";
    const headers = { authorization: "Bearer " + credentials.entries.management.token, "content-type": "application/json" };
    const post = (route: string, input: object) => fetch(base + route, { method: "POST", headers, body: JSON.stringify(input) });
    const exportRows = (scope: string[]) => post("/exports", { scope, format: "json", request_id: randomUUID(), service_instance_id: run.found.service_instance_id });
    const response = await exportRows(["inventory"]);
    const entry = envelope({ value: await response.json() }, ApiWriteResponseSchema);
    const receipt = createValidator(LabExportReceiptSchema)(entry.data?.result);
    if (!receipt.valid) throw new Error("导出回执无效。");
    const download = () => fetch(base + "/exports/" + receipt.value.export_id, { headers });
    const bytes = await (await download()).text();
    const update = async (revision: number, import_bytes: number, import_records: number) => {
      Object.assign(config.limits, { import_bytes, import_records });
      await writeFile(path, JSON.stringify(config));
      expect((await env.runCli(["config", "reload", "--expected-config-revision", String(revision), "--service-instance-id", run.found.service_instance_id])).code).toBe(0);
      const limits = await fetch(base + "/imports/limits", { headers });
      expect(await limits.json()).toMatchObject({ data: { import_bytes } });
    };
    const change = () => ({ section: "drugs", id: randomUUID(), expected_version: 0, value: { name: "药品", cas_number: null, description: null } });
    const input = { format: "json", reason: "检查导入", authorization_source: "测试", changes: [change(), change()] };
    await update(1, 128, 1);
    expect((await post("/imports/preview", input)).status).toBe(413);
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(Buffer.alloc(100, 32)); controller.enqueue(Buffer.alloc(100, 32)); controller.close();
    } });
    const upload = { method: "POST", headers, body: stream, duplex: "half" } as const;
    expect((await fetch(base + "/imports/preview", upload)).status).toBe(413);
    expect((await exportRows(["inventory"])).status).toBe(422);
    expect(await (await download()).text()).toBe(bytes);
    await update(2, 8192, 1);
    expect((await post("/imports/preview", input)).status).toBe(422);
    expect((await post("/changes/preview", { reason: input.reason, authorization_source: input.authorization_source, changes: input.changes })).status).toBe(422);
    await update(3, 8192, 2);
    expect((await fetch(base + "/imports/preview", { method: "POST", headers, body: JSON.stringify(input).padEnd(5000) })).status).toBe(200);
    await env.stop(run);
  }, 60000);
  it("CLI 和 MCP 查询已装载的脱敏配置，保留磁盘修改前的版本", async () => {
    const env = current(), path = join(env.runtime, "config/service.json");
    const config = JSON.parse(await readFile(path, "utf8"));
    config.editors = { xlsx_executable: "private-editor-path", xlsx_args: ["private-editor-argument"] };
    await writeFile(path, JSON.stringify(config));
    const run = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const diagnostic = await callMcp(client, McpToolName.GetLabDiagnostics, { section: McpDiagnosticSection.Config });
    const view = envelope(diagnostic.body, ConfigResponseSchema);
    expect(view.data).toMatchObject({ config_revision: 1, editors: { xlsx_executable_configured: true }, persistence: config.persistence });
    expect(JSON.stringify(view)).not.toContain("private-editor");
    const candidate = { ...config, limits: { ...config.limits, page_default: 1, page_max: 1 }, persistence: { ...config.persistence, detail_retention_days: config.persistence.detail_retention_days + 1 } };
    await writeFile(path, JSON.stringify(candidate));
    const cli = await env.runCli(["config", "get"]);
    expect(cli.code).toBe(0);
    expect(envelope(JSON.parse(cli.text), ConfigResponseSchema)).toEqual(view);
    const reload = (revision: number, id = randomUUID()) => env.runCli(["config", "reload", "--expected-config-revision", String(revision),
      "--service-instance-id", run.found.service_instance_id, "--request-id", id]).then(result => envelope(JSON.parse(result.text), ApiWriteResponseSchema));
    const request_id = randomUUID(), applied = await reload(1, request_id);
    expect(applied.data?.result).toEqual({ config_revision: 2, changed: true });
    expect((await env.runCli(["layout", "get", "--limit", "2"])).code).toBe(1);
    expect((await reload(2)).data?.result).toEqual({ config_revision: 2, changed: false });
    expect(await reload(1)).toMatchObject({ request_registered: false, error: { code: ApiErrorCode.PreconditionFailed } });
    await writeFile(path, JSON.stringify({ ...candidate, limits: { ...candidate.limits, page_default: 2 } }));
    expect(await reload(2)).toMatchObject({ request_registered: false, error: { code: ApiErrorCode.InvalidConfiguration } });
    await writeFile(path, JSON.stringify({ ...candidate, limits: config.limits, serial: { ...candidate.serial, device_instance_id: "pending" } }));
    expect(await reload(2)).toMatchObject({ request_registered: false, error: { code: ApiErrorCode.PreconditionFailed } });
    expect(await reload(1, request_id)).toEqual(applied);
    const active = await callMcp(client, McpToolName.GetLabDiagnostics, { section: McpDiagnosticSection.Config });
    expect(envelope(active.body, ConfigResponseSchema).data).toMatchObject({ config_revision: 2, limits: candidate.limits, persistence: candidate.persistence,
      serial: { device_configured: false } });
    await writeFile(path, JSON.stringify({ ...candidate, limits: { ...candidate.limits, request_records: 1, emergency_records: 1 } }));
    expect((await reload(2)).data?.result).toEqual({ config_revision: 3, changed: true });
    expect(await reload(3)).toMatchObject({ request_registered: false, error: { code: ApiErrorCode.ResourceLimit } });
    expect(await reload(1, request_id)).toEqual(applied);
    const credentials = JSON.parse(await readFile(join(env.runtime, "credentials/access.json"), "utf8"));
    const denied = await fetch(`http://127.0.0.1:${run.found.port}/v1/config`, { headers: { Authorization: "Bearer " + credentials.entries.vision.token } });
    expect(denied.status).toBe(403);
    await env.stop(run);
    const second = await env.start(run.found.service_instance_id, { delayed_motion: false });
    const retry = () => env.runCli(["config", "reload", "--expected-config-revision", "1", "--service-instance-id", second.found.service_instance_id]);
    expect(envelope(JSON.parse((await retry()).text), ApiWriteResponseSchema).data?.result).toEqual({ config_revision: 1, changed: false });
    expect(envelope(JSON.parse((await retry()).text), ApiWriteResponseSchema).error?.code).toBe(ApiErrorCode.ResourceLimit);
    await env.stop(second);
  }, 60000);
  it("CLI 和 MCP 读取同一已发布设备状态，视觉用途不能读取完整状态", async () => {
    const env = current(), run = await env.start(undefined, { delayed_motion: false });
    const client = await env.connect();
    await ready(client);
    const mcp = await callMcp(client, McpToolName.GetLabDiagnostics, { section: McpDiagnosticSection.Devices });
    expect(mcp.result.isError).toBe(false);
    expect(mcp.body.value).toMatchObject({ service_instance_id: run.found.service_instance_id, data: { devices: [{
      locked: false, state: { device_state_version: expect.any(Number), hardware_verified: false, resources: { UV: { reference: expect.any(Object) } } },
    }] } });
    const cli = await env.runCli(["device", "status"]);
    expect(cli.code).toBe(0);
    const full = envelope(JSON.parse(cli.text), DeviceListResponseSchema).data!;
    expect(mcp.body.value).toMatchObject({ data: deviceDiagnostics(full) });
    expect(JSON.stringify(mcp.body.value)).not.toContain('"evidence_ids"');
    const state = full.devices[0]!.state;
    const evidence = { device_id: state.device_id, device_state_version: state.device_state_version,
      path: "resources.SYRINGE.stopped", offset: 0, limit: 1 };
    const detail = (e: typeof evidence) => callMcp(client, McpToolName.GetLabDiagnostics, { section: McpDiagnosticSection.Devices, evidence: e });
    const ids = state.resources.SYRINGE.stopped.evidence_ids;
    expect((await detail(evidence)).body.value).toMatchObject({ data: { total: ids.length, evidence_ids: ids.slice(0, 1) } });
    expect((await detail({ ...evidence, device_state_version: state.device_state_version + 1 })).body.value)
      .toMatchObject({ error: { code: ApiErrorCode.PreconditionFailed } });
    const credentials = JSON.parse(await readFile(join(env.runtime, "credentials/access.json"), "utf8"));
    const denied = await fetch(`http://127.0.0.1:${run.found.port}/v1/devices`, { headers: { Authorization: `Bearer ${credentials.entries.vision.token}` },
      signal: AbortSignal.timeout(10000) });
    expect(denied.status).toBe(403);
    await env.stop(run);
  }, 60000);
  it("CLI 和 MCP 分页查询布局，游标绑定用途与任务范围", async () => {
    const env = current(), run = await env.start(undefined, { delayed_motion: false });
    const client = await env.connect();
    await ready(client);
    const read = (input: Record<string, unknown> = {}) => callMcp(client, McpToolName.QueryLabLayout, input);
    const whole = envelope((await read()).body, LayoutResponseSchema);
    expect(whole.data).toMatchObject({ task_id: null, next_cursor: null, layout: { targets: expect.any(Array) } });
    const first = envelope((await read({ limit: 1 })).body, LayoutResponseSchema);
    const cursor = first.data?.next_cursor;
    if (!cursor) throw new Error("Missing layout cursor.");
    const layout = JSON.parse(await readFile(join(env.runtime, "config/layout.json"), "utf8"));
    const catalog = JSON.parse(await readFile(join(env.runtime, "data/catalog.json"), "utf8"));
    const physical = (input: Record<string, unknown>) => callMcp(client, McpToolName.QueryLabData, { section: McpLabDataSection.Layout, ...input });
    expect(envelope((await physical({})).body, LayoutResponseSchema).data).toEqual({ task_id: null, sources: catalog.sources, layout, next_cursor: null });
    expect(whole.data?.layout.layout_id).not.toBe(layout.layout_id);
    const physicalFirst = envelope((await physical({ limit: 1 })).body, LayoutResponseSchema).data;
    expect(physicalFirst?.sources).toEqual(catalog.sources.slice(0, 1));
    if (!physicalFirst?.next_cursor) throw new Error("Missing physical layout cursor.");
    const physicalNext = envelope((await physical({ cursor: physicalFirst.next_cursor })).body, LayoutResponseSchema).data;
    expect(physicalNext).toEqual({ task_id: null, sources: catalog.sources.slice(1), layout, next_cursor: null });
    expect((await physical({ cursor })).body).toMatchObject({ status: 400 });
    expect((await read({ cursor: physicalFirst.next_cursor })).body).toMatchObject({ status: 400 });
    const physicalCli = await env.runCli(["data", "get", "--section", "layout"]);
    expect(physicalCli.code).toBe(0);
    expect(envelope(JSON.parse(physicalCli.text), LayoutResponseSchema).data?.layout).toEqual(layout);
    const device = await env.runCli(["layout", "get", "--limit", "1"]);
    expect(device.code).toBe(0);
    const cliPage = envelope(JSON.parse(device.text), LayoutResponseSchema);
    expect(cliPage.data).toMatchObject({ ...first.data, next_cursor: expect.any(String) });
    const next = envelope((await read({ cursor })).body, LayoutResponseSchema);
    expect([...first.data!.sources, ...next.data!.sources]).toEqual(whole.data!.sources);
    expect([...first.data!.layout.targets, ...next.data!.layout.targets]).toEqual(whole.data!.layout.targets);
    expect((await env.runCli(["layout", "get", "--cursor", cursor])).code).toBe(1);
    const submitted = await callMcp(client, McpToolName.ExecuteMoves, { confirm: true, async_exec: true, service_instance_id: run.found.service_instance_id,
      move_list: [{ action: ActionType.Wait, seconds: 0.01 }] });
    const task_id = taskId(submitted.body);
    expect(envelope((await read({ task_id })).body, LayoutResponseSchema).data).toEqual({ ...whole.data, task_id });
    expect((await read({ task_id, cursor })).body).toMatchObject({ status: 400, value: { error: { code: "INVALID_REQUEST" } } });
    await env.stop(run);
  }, 60000);
  it("CLI 暂停及取消，MCP 按版本恢复同一等待任务", async () => {
    const env = current(), run = await env.start(undefined, { delayed_motion: false });
    const client = await env.connect(), { service_instance_id } = run.found;
    await ready(client);
    const accepted = await callMcp(client, McpToolName.ExecuteMoves, { confirm: true, async_exec: true, service_instance_id,
      move_list: [{ action: ActionType.Wait, seconds: 30 }] });
    const task_id = taskId(accepted.body);
    const currentTask = async () => retainedTask((await callMcp(client, McpToolName.GetExecutionStatus, { task_id })).body).data;
    await expect.poll(currentTask).toMatchObject({ status: TaskStatus.Running, progress: { deadline_at: expect.any(String) } });
    const before = (await currentTask())!;
    const control = (operation: string, version: number) => env.runCli(["task", operation, "--task-id", task_id,
      "--service-instance-id", service_instance_id, "--expected-task-version", String(version)]);
    const paused = await control("pause", before.task_version);
    expect(paused.code).toBe(0);
    expect(await currentTask()).toMatchObject({ status: TaskStatus.Paused, progress: before.progress });
    const stale = { task_id, service_instance_id, expected_task_version: before.task_version };
    expect((await callMcp(client, McpToolName.ResumeExecution, stale)).body).toMatchObject({ status: 409,
      value: { request_registered: false, error: { code: "TASK_VERSION_CONFLICT" } } });
    const request = { ...stale, expected_task_version: before.task_version + 1, request_id: randomUUID() };
    const pausedTask = (await currentTask())!;
    const budgetScope = { task_id, service_instance_id, expected_task_version: pausedTask.task_version,
      expected_plan_revision: pausedTask.plan_revision, pause_id: pausedTask.pause!.pause_id };
    expect((await callMcp(client, McpToolName.ReviseTitrationBudget, { ...budgetScope, declared_current_volume_ml: 0,
      additional_budget_ml: 0.01, reason: "测试任务类型检查", authorization_source: "测试授权" })).body).toMatchObject({ status: 409,
      value: { request_registered: false, error: { code: "TASK_STATE_CONFLICT" } } });
    expect((await callMcp(client, McpToolName.ResumeExecution, budgetScope)).body).toMatchObject({ status: 409,
      value: { request_registered: false, error: { code: "TASK_STATE_CONFLICT" } } });
    const restored = await callMcp(client, McpToolName.ResumeExecution, request);
    expect(restored.body).toMatchObject({ status: 202, value: { data: { result: { status: TaskStatus.Running } } } });
    expect((await callMcp(client, McpToolName.ResumeExecution, request)).body["value"]).toEqual(restored.body["value"]);
    expect(await currentTask()).toMatchObject({ status: TaskStatus.Running, progress: before.progress });
    expect((await control("cancel", before.task_version + 2)).code).toBe(0);
    expect(await currentTask()).toMatchObject({ status: TaskStatus.Cancelled });
    await env.stop(run);
    expect((await persisted(env.runtime, task_id)).task?.value.status).toBe(TaskStatus.Cancelled);
  }, 60000);
  it("MCP会话切换与正式重启保留UV结算，旧会话不重投", async () => {
    const env = current(), first = await env.start(), client = await env.connect(); await ready(client);
    const diagnostics = envelope((await callMcp(client, McpToolName.GetLabDiagnostics)).body, ServiceResponseSchema);
    expect(diagnostics).toMatchObject({ service_instance_id: first.found.service_instance_id, data: { storage_status: "verified", device_ready: true,
      hardware_verified: false, capabilities: { supported_actions: expect.arrayContaining(Object.values(ActionType).filter(action => action !== ActionType.Titrate)) } } });
    expect(diagnostics.data?.capabilities.supported_actions).not.toContain(ActionType.Titrate);
    const preview = await callMcp(client, McpToolName.ExecuteMoves, uv_plan);
    expect(preview.body).toMatchObject({ return_reason: "preview", correlation: { request_id: null } });
    const waited = await callMcp(client, McpToolName.ExecuteMoves, { ...wait_plan, confirm: true, service_instance_id: first.found.service_instance_id });
    expect(waited.body).toMatchObject({ return_reason: "terminal", fresh: true, value: { data: { status: "succeeded" } } });
    const wait_task = retainedTask(waited.body).data?.task_id;
    if (!wait_task) throw new Error("Completed wait identity unavailable.");
    const wait_logs = await taskLogs(client, wait_task);
    expect(wait_logs.items[0]?.event_type).toBe(JournalEventType.TaskAccepted);
    expect((await taskLogs(client, wait_task, 1, wait_logs.next_cursor!)).items[0]?.record_seq).toBeGreaterThan(wait_logs.items[0]!.record_seq);
    const request_id = randomUUID(), submit = { ...uv_plan, confirm: true, async_exec: true, service_instance_id: first.found.service_instance_id, request_id };
    const accepted = await callMcp(client, McpToolName.ExecuteMoves, submit), task_id = taskId(accepted.body);
    expect(taskId((await callMcp(client, McpToolName.ExecuteMoves, submit)).body)).toBe(task_id);
    await expect.poll(async () => retainedTask((await callMcp(client, McpToolName.GetExecutionStatus, { task_id })).body).data,
      { timeout: 3000, interval: 100 }).toMatchObject({ status: "running", inflight_unit: { operation_id: expect.any(String) } });
    await env.disconnect(client);
    const next = await env.connect();
    const done = await callMcp(next, McpToolName.GetExecutionStatus, { task_id, wait_timeout_ms: 30000 });
    expect(done.result.isError).toBe(false);
    const completed = retainedTask(done.body);
    expect(completed).toMatchObject({ data: { task_id, status: "succeeded", budgets: [{ used_steps: "500", reserved_steps: "0" }],
      progress: { confirmed_steps: "500" } } });
    expect(envelope((await callMcp(next, McpToolName.GetRequestStatus, { request_id })).body, RequestResponseSchema))
      .toMatchObject({ data: { purpose: "mcp", request_id, task_id, status: "succeeded" } });
    await env.stop(first);
    const saved = await persisted(env.runtime, task_id);
    expect(saved.task?.value.status).toBe("succeeded");
    expect(saved.task?.value.budgets).toEqual(completed.data?.budgets);
    expect(saved.inventory?.value.remaining).toEqual({ numerator: "99991250", denominator: "1" });
    expect(saved.device?.value.resources.UV.position).toMatchObject({ value: 500 });
    const restarted = await env.start(first.found.service_instance_id), fresh = await env.connect(); await ready(fresh);
    expect(restarted.found.service_instance_id).not.toBe(first.found.service_instance_id);
    expect((await taskLogs(fresh, wait_task)).items[0]).toEqual(wait_logs.items[0]);
    const old_logs = await callMcp(fresh, McpToolName.GetExecutionStatus, { task_id: wait_task, detail: McpDetail.Logs, cursor: wait_logs.next_cursor! });
    expect(old_logs.result.isError).toBe(true);
    expect(old_logs.body).toMatchObject({ kind: "response", status: 400, value: { error: { code: "INVALID_REQUEST" } } });
    const old = await callMcp(next, McpToolName.ExecuteMoves, submit);
    expect(old.result.isError).toBe(true);
    expect(old.body).toMatchObject({ code: "DISCOVERY_CHANGED", write_outcome: "not_sent", request_id });
    expect(retainedTask((await callMcp(fresh, McpToolName.GetExecutionStatus, { task_id })).body).data).toEqual(completed.data);
    const missing = await callMcp(fresh, McpToolName.GetRequestStatus, { request_id });
    expect(missing.body).toMatchObject({ value: { error: { code: "NOT_FOUND" } } });
    const newWait = await callMcp(fresh, McpToolName.ExecuteMoves, { ...wait_plan, confirm: true, service_instance_id: restarted.found.service_instance_id });
    expect(newWait.body).toMatchObject({ return_reason: "terminal", value: { data: { status: "succeeded" } } });
    await env.stop(restarted);
    expect((await persisted(env.runtime, task_id)).inventory?.value.remaining).toEqual(saved.inventory?.value.remaining);
    await env.unchanged();
  }, 180000);
  it("MCP真实单Start固定受理并去重，重启保留单次Inspect日志且库存液路保持", async () => {
    const env = current(), initial = await persisted(env.runtime);
    expect(initial.inventories.every(inventory => inventory !== null)).toBe(true);
    const running = await env.start(undefined, { delayed_motion: false }), client = await env.connect(); await ready(client);
    expect(envelope((await callMcp(client, McpToolName.GetLabDiagnostics)).body, ServiceResponseSchema).data)
      .toMatchObject({ hardware_verified: false, capabilities: { supported_actions: expect.arrayContaining([ActionType.Start]) } });
    const plan = { move_list: [{ action: ActionType.Start }] }, submissions = new Map<string, unknown>();
    const submit = async (connection: Client, instance: string, request_id: string) => {
      const accepted = await callMcp(connection, McpToolName.ExecuteMoves, { ...plan, confirm: true, async_exec: true, service_instance_id: instance, request_id });
      expect(accepted.result.isError).toBe(false);
      expect(accepted.body).toMatchObject({ status: 202 });
      const task_id = taskId(accepted.body), response = envelope(accepted.body, ApiWriteResponseSchema);
      expect(response).toMatchObject({ request_id, request_registered: true, data: { task_id,
        result: { task_id, mock: true, status: TaskStatus.Accepted, task_version: 1, plan_revision: 1, progress_seq: 0 } } });
      if (submissions.has(request_id)) expect(response).toEqual(submissions.get(request_id)); else submissions.set(request_id, response);
      return task_id;
    };
    const readTask = async (connection: Client, task_id: string) => retainedTask((await callMcp(connection, McpToolName.GetExecutionStatus, { task_id })).body).data;
    const expected = { status: TaskStatus.Succeeded, budgets: [], progress: { action: ActionType.Start, stage: StartupStage.Done, completed: true,
      required_resources: [], resource_index: 0, board_index: 0 } };
    const request_id = randomUUID(), task_id = await submit(client, running.found.service_instance_id, request_id);
    await expect.poll(() => readTask(client, task_id), { timeout: 15000, interval: 100 }).toMatchObject(expected);
    expect(await submit(client, running.found.service_instance_id, request_id)).toBe(task_id);
    const completed = await readTask(client, task_id), logs = await allTaskLogs(client, task_id);
    await env.disconnect(client); await env.stop(running); const first = await persisted(env.runtime, task_id);
    const restarted = await env.start(running.found.service_instance_id, { delayed_motion: false }), fresh = await env.connect(); await ready(fresh);
    expect(restarted.found.service_instance_id).not.toBe(running.found.service_instance_id);
    expect(await readTask(fresh, task_id)).toEqual(completed);
    expect((await allTaskLogs(fresh, task_id)).items).toEqual(logs.items);
    const next_request = randomUUID(), next_id = await submit(fresh, restarted.found.service_instance_id, next_request); expect(next_id).not.toBe(task_id);
    await expect.poll(() => readTask(fresh, next_id), { timeout: 15000, interval: 100 }).toMatchObject(expected);
    expect(await submit(fresh, restarted.found.service_instance_id, next_request)).toBe(next_id);
    const next_logs = await allTaskLogs(fresh, next_id);
    await env.disconnect(fresh); await env.stop(restarted); const second = await persisted(env.runtime, next_id);
    for (const [index, saved] of [first, second].entries()) {
      expect(saved.reset_records).toHaveLength(1);
      const reset = saved.reset_records[0]!, saved_id = [task_id, next_id][index]!, saved_logs = [logs, next_logs][index]!;
      expect(reset.service_instance_id).toBe([running, restarted][index]!.found.service_instance_id);
      expect(reset.payload.communication_generation).toBe(saved.device?.value.communication_generation);
      expect(saved.task?.value).toMatchObject({ ...expected, plan }); expect(saved.task?.value.plan.move_list).toHaveLength(1);
      expect(saved.device?.value.resources).toEqual(reset.payload.changes[0].replacement.value.resources);
      expect(saved.device?.value.liquid_path).toEqual(reset.payload.changes[0].replacement.value.liquid_path);
      expect(saved.inventories).toEqual(initial.inventories);
      expect(saved.intents.filter(record => record.correlation.task_id === saved_id)).toHaveLength(0);
      const enables = saved.intents.filter(record => record.record_seq < reset.record_seq && record.payload.command.operation === NativeOperation.Enable);
      expect(enables.map(record => record.payload.command)).toEqual([Board.B1, Board.B2].map(board => ({ operation: NativeOperation.Enable, params: { board } })));
      for (const intent of enables) expect(intent.payload.communication_generation).toBe(reset.payload.communication_generation);
      const inspections = saved.startup_records.filter(record => record.correlation.task_id === saved_id); expect(inspections).toHaveLength(1);
      const inspection = inspections[0]!;
      expect(inspection.payload.operation).toBe(StartupLifecycleOperation.Inspect);
      expect(inspection.payload.changes).toHaveLength(1);
      expect(inspection.payload.action_result?.progress).toEqual(saved.task?.value.progress);
      expect(inspection.correlation.action_id).toBe(saved.task?.value.action_ids[0]);
      expect(saved_logs.items.map(item => item.event_type)).toEqual([JournalEventType.TaskAccepted, JournalEventType.StartupLifecycleCommitted]);
      expect(saved_logs.items[0]!.record_seq).toBeGreaterThan(reset.record_seq);
      expect(saved_logs.items[1]!.event_id).toBe(inspection.event_id);
    }
    expect(second.device?.value.communication_generation).not.toBe(first.device?.value.communication_generation);
    expect(second.reset_records[0]!.event_id).not.toBe(first.reset_records[0]!.event_id); await env.unchanged();
  }, 180000);
  it.each([1, 2])("MCP单加水首轮清洗 %i 次、同管复做免洗，去重与权威库存一致", async cycles => {
    const env = current(), snapshotPath = join(env.runtime, "config/simulation.json");
    const original = await readFile(snapshotPath), fixture = JSON.parse(original.toString("utf8"));
    if (cycles !== fixture.actions.pre_clean.cycles) {
      fixture.actions.pre_clean.cycles = cycles; await writeFile(snapshotPath, JSON.stringify(fixture));
    }
    const running = await env.start(undefined, { delayed_motion: false }), client = await env.connect(); await ready(client);
    const request_id = randomUUID(), request = { move_list: [{ action: ActionType.Water, volume_ml: 0.0025, target_tube: 0 }], initial_volumes_ml: { "0": 0 },
      confirm: true, async_exec: true, service_instance_id: running.found.service_instance_id, request_id };
    const task_id = taskId((await callMcp(client, McpToolName.ExecuteMoves, request)).body);
    expect(taskId((await callMcp(client, McpToolName.ExecuteMoves, request)).body)).toBe(task_id);
    const completed = (id: string, action_index: number) => expect.poll(
      async () => retainedTask((await callMcp(client, McpToolName.GetExecutionStatus, { task_id: id })).body).data,
      { timeout: 45000, interval: 200 }).toMatchObject({ status: "succeeded", action_index,
      budgets: [{ used_steps: "100", reserved_steps: "0" }], progress: { action: "water", completed: true, delivered_steps: "100" } });
    await completed(task_id, 0);
    const repeated_id = taskId((await callMcp(client, McpToolName.ExecuteMoves, {
      ...request, request_id: randomUUID(), initial_volumes_ml: { "0": 0.0025 },
    })).body);
    await completed(repeated_id, 0);
    await env.stop(running); const first = await persisted(env.runtime, task_id), saved = await persisted(env.runtime, repeated_id);
    expect(first.task?.value.plan.move_list.map(step => step.action)).toEqual([ActionType.Water]);
    expect(saved.task?.value.plan.move_list.map(step => step.action)).toEqual([ActionType.Water]);
    expect(first.task?.value.progress).toMatchObject({ action: ActionType.Water,
      clean_progress: { stage: CleanStage.Done, cycle_count: cycles, cycle_index: cycles - 1 } });
    expect(saved.task?.value.progress).not.toHaveProperty("clean_progress");
    expect(saved.clean_inventory?.value.remaining).toEqual({ numerator: String(100000000 - cycles * 6750000 - 5000), denominator: "1" });
    expect(saved.task?.value.status).toBe("succeeded"); expect(saved.device?.value.hardware_verified).toBe(false);
    expect(saved.device?.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
    expect(saved.device?.value.resources.Z.position.value).toBe(0);
    if (cycles !== 1) await writeFile(snapshotPath, original);
    await env.unchanged();
  }, 180000);
  it("MCP通过正式双泵准备完成添加，前后清洗和药品库存结算一致", async () => {
    const env = current(), running = await env.start(), client = await env.connect(); await ready(client);
    const request_id = randomUUID(), request = { move_list: [{ action: ActionType.Add, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.0025, target_tube: 0, post_clean_count: 1 }],
      initial_volumes_ml: { "0": 0 }, confirm: true, async_exec: true, service_instance_id: running.found.service_instance_id, request_id };
    const task_id = taskId((await callMcp(client, McpToolName.ExecuteMoves, request)).body);
    expect(taskId((await callMcp(client, McpToolName.ExecuteMoves, request)).body)).toBe(task_id);
    await expect.poll(async () => retainedTask((await callMcp(client, McpToolName.GetExecutionStatus, { task_id })).body).data,
      { timeout: 180000, interval: 200 }).toMatchObject({ status: "succeeded", budgets: [{ used_steps: "100", reserved_steps: "0" }],
      progress: { action: "add", completed: true, delivered_steps: "100", stage: "done" } });
    const add_logs = await taskLogs(client, task_id, 200);
    expect(add_logs.items.map(item => item.event_type)).toEqual(expect.arrayContaining([JournalEventType.TaskAccepted, JournalEventType.AddLifecycleCommitted, JournalEventType.EffectCommitted]));
    expect(add_logs.items.map(item => item.record_seq)).toEqual(add_logs.items.map(item => item.record_seq).sort((left, right) => left - right));
    await env.stop(running); const saved = await persisted(env.runtime, task_id);
    const restarted = await env.start(running.found.service_instance_id), fresh = await env.connect(); await ready(fresh);
    expect((await taskLogs(fresh, task_id, 200)).items).toEqual(add_logs.items);
    await env.stop(restarted);
    expect(saved.drug_inventory?.value.remaining).toEqual({ numerator: "9997500", denominator: "1" });
    expect(saved.water_inventory?.value.remaining).toEqual({ numerator: "86500000", denominator: "1" });
    expect(saved.device?.value).toMatchObject({ hardware_verified: false, resources: { WATER: { position: { value: 200000 } }, Z: { position: { value: 0 } } },
      liquid_path: { syringe_contents: { value: { volume_nl: { numerator: "0", denominator: "1" } } } } }); await env.unchanged();
  }, 240000);
  it("MCP通过正式RACK准备完成振荡，重启查询及再次执行保持原库存", async () => {
    const env = current(), running = await env.start(), client = await env.connect(); await ready(client);
    const request_id = randomUUID(), request = { move_list: [{ action: ActionType.Shake, cycles: 2 }], confirm: true, async_exec: true,
      service_instance_id: running.found.service_instance_id, request_id };
    const task_id = taskId((await callMcp(client, McpToolName.ExecuteMoves, request)).body);
    expect(taskId((await callMcp(client, McpToolName.ExecuteMoves, request)).body)).toBe(task_id);
    await expect.poll(async () => retainedTask((await callMcp(client, McpToolName.GetExecutionStatus, { task_id })).body).data,
      { timeout: 90000, interval: 200 }).toMatchObject({ status: "succeeded", budgets: [],
      progress: { action: "shake", completed: true, cycle_index: 2, cycle_count: 2, origin_steps: 0 } });
    const logs = await taskLogs(client, task_id, 200);
    expect(logs.items.map(item => item.event_type)).toEqual(expect.arrayContaining([JournalEventType.TaskAccepted, JournalEventType.EffectCommitted, JournalEventType.ShakeLifecycleCommitted]));
    await env.stop(running); const first = await persisted(env.runtime, task_id);
    const restarted = await env.start(running.found.service_instance_id), fresh = await env.connect(); await ready(fresh);
    expect((await taskLogs(fresh, task_id, 200)).items).toEqual(logs.items);
    expect(retainedTask((await callMcp(fresh, McpToolName.GetExecutionStatus, { task_id })).body).data).toMatchObject({ status: "succeeded" });
    const next_id = taskId((await callMcp(fresh, McpToolName.ExecuteMoves, { move_list: request.move_list, confirm: true, async_exec: true,
      service_instance_id: restarted.found.service_instance_id, request_id: randomUUID() })).body);
    await expect.poll(async () => retainedTask((await callMcp(fresh, McpToolName.GetExecutionStatus, { task_id: next_id })).body).data,
      { timeout: 90000, interval: 200 }).toMatchObject({ status: "succeeded", progress: { completed: true, cycle_index: 2, origin_steps: 0 } });
    await env.stop(restarted); const second = await persisted(env.runtime, next_id);
    for (const saved of [first, second]) {
      expect(saved.device?.value.resources.RACK).toMatchObject({ position: { knowledge: "known", value: 0 }, stopped: { knowledge: "known", value: true, basis: "command_derived" } });
      expect(saved.water_inventory?.value.remaining).toEqual({ numerator: "100000000", denominator: "1" });
      expect(saved.inventory?.value.remaining).toEqual({ numerator: "100000000", denominator: "1" });
      expect(saved.drug_inventory?.value.remaining).toEqual({ numerator: "10000000", denominator: "1" });
      expect(saved.device?.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
    }
    expect(second.device?.value.communication_generation).not.toBe(first.device?.value.communication_generation); await env.unchanged();
  }, 240000);
  it("MCP通过正式准备完成独立清洗，重启查询与再次清洗累计扣减", async () => {
    const env = current(), running = await env.start(), client = await env.connect(); await ready(client);
    expect(envelope((await callMcp(client, McpToolName.GetLabDiagnostics)).body, ServiceResponseSchema).data?.capabilities.supported_actions).toContain(ActionType.Clean);
    const request_id = randomUUID(), request = { move_list: [{ action: ActionType.Clean, cycles: 2 }], confirm: true, async_exec: true,
      service_instance_id: running.found.service_instance_id, request_id };
    const task_id = taskId((await callMcp(client, McpToolName.ExecuteMoves, request)).body);
    expect(taskId((await callMcp(client, McpToolName.ExecuteMoves, request)).body)).toBe(task_id);
    await expect.poll(async () => retainedTask((await callMcp(client, McpToolName.GetExecutionStatus, { task_id })).body).data,
      { timeout: 180000, interval: 200 }).toMatchObject({ status: "succeeded", budgets: [], progress: { action: ActionType.Clean, stage: "done", completed: true, cycle_index: 1, cycle_count: 2 } });
    const completed = retainedTask((await callMcp(client, McpToolName.GetExecutionStatus, { task_id })).body).data;
    const logs = await allTaskLogs(client, task_id); expect(logs.items.map(item => item.event_type)).toEqual(expect.arrayContaining([JournalEventType.TaskAccepted, JournalEventType.EffectCommitted]));
    await env.stop(running); const first = await persisted(env.runtime, task_id);
    const restarted = await env.start(running.found.service_instance_id), fresh = await env.connect(); await ready(fresh);
    expect(retainedTask((await callMcp(fresh, McpToolName.GetExecutionStatus, { task_id })).body).data).toEqual(completed);
    expect((await allTaskLogs(fresh, task_id)).items).toEqual(logs.items);
    const next_id = taskId((await callMcp(fresh, McpToolName.ExecuteMoves, { move_list: request.move_list, confirm: true, async_exec: true,
      service_instance_id: restarted.found.service_instance_id, request_id: randomUUID() })).body);
    await expect.poll(async () => retainedTask((await callMcp(fresh, McpToolName.GetExecutionStatus, { task_id: next_id })).body).data,
      { timeout: 180000, interval: 200 }).toMatchObject({ status: "succeeded", progress: { completed: true, cycle_index: 1, cycle_count: 2 } });
    const next_logs = await allTaskLogs(fresh, next_id);
    await env.stop(restarted); const second = await persisted(env.runtime, next_id);
    expect(first.clean_inventory?.value.remaining).toEqual({ numerator: "86500000", denominator: "1" }); expect(second.clean_inventory?.value.remaining).toEqual({ numerator: "73000000", denominator: "1" });
    for (const saved of [first, second]) {
      expect(saved.task?.value).toMatchObject({ status: "succeeded", budgets: [], progress: { action: ActionType.Clean, stage: "done", completed: true } });
      expect(saved.device?.value).toMatchObject({ hardware_verified: false, resources: { Z: { position: { value: 0 } }, SYRINGE: { position: { value: 0 } }, WATER: { position: { value: 200000 } } },
        liquid_path: { last_completed_action: { action: ActionType.Clean, action_id: saved.task!.value.action_ids[0] },
          skip_basis: { kind: CleanSkipBasisKind.StandaloneCleanCompleted, action: ActionType.Clean, cycle_count: 2,
            evidence_ids: [saved.device?.value.liquid_path.last_completed_action?.event_id] }, syringe_contents: { value: { volume_nl: { numerator: "0", denominator: "1" } } } } });
      const event_id = saved.device?.value.liquid_path.last_completed_action?.event_id; expect(event_id).toBeDefined();
      expect((saved.task!.entity_id === task_id ? logs : next_logs).items.map(item => item.event_id)).toContain(event_id);
      expect(saved.water_inventory).toEqual(saved.clean_inventory); expect(saved.clean_inventory?.value.reserved).toEqual({ numerator: "0", denominator: "1" });
      expect(saved.inventory?.value.remaining).toEqual({ numerator: "100000000", denominator: "1" }); expect(saved.drug_inventory?.value.remaining).toEqual({ numerator: "10000000", denominator: "1" });
    }
    expect(second.device?.value.communication_generation).not.toBe(first.device?.value.communication_generation); await env.unchanged();
  }, 360000);
  it("CLI 和 MCP 分页读取模型目录与完整标签", async () => {
    const env = current(), { resources } = await stageTitrationRuntime(env.runtime);
    const model = resources.models[0]!;
    const directory = join(env.runtime, "models"), configPath = join(env.runtime, "config/service.json");
    await mkdir(directory);
    const config = JSON.parse(await readFile(configPath, "utf8"));
    config.vision.model_directory = directory;
    await writeFile(configPath, JSON.stringify(config));
    for (const [file, name] of [["first", model.name], ["second", "第二个模型"]]) {
      await writeFile(join(directory, file + ".onnx"), "fixture");
      await writeFile(join(directory, file + ".json"), JSON.stringify({ name, type: model.model_type,
        infer_size: [model.input_size.width, model.input_size.height],
        classes: Object.fromEntries(model.labels.map(label => [label.class_index, { id: label.label_id, name: label.name, color: label.color }])) }));
    }
    await writeFile(join(env.runtime, "data/vision-model-map.json"), JSON.stringify({ schema_version: 1,
      bindings: [{ file: "first.onnx", model_id: model.model_id }] }));
    const run = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const capability = await callMcp(client, McpToolName.QueryLabData, { section: McpLabDataSection.VisionCapabilities });
    const supported = envelope(capability.body, VisionCapabilitiesResponseSchema).data!;
    expect(supported).toMatchObject({ project_schema_versions: [1], speed_provider_types: ["critical"], recording_defaults: resources.projects[0]!.content.recording });
    expect(supported.recording_codecs).toContain(supported.recording_defaults.recorder.codec);
    expect(supported.recording_presets).toContain(supported.recording_defaults.recorder.preset);
    const cliCapability = await env.runCli(["vision", "capabilities"]);
    expect(envelope(JSON.parse(cliCapability.text), VisionCapabilitiesResponseSchema).data).toEqual(supported);
    const section = McpLabDataSection.VisionModels;
    const first = envelope((await callMcp(client, McpToolName.QueryLabData, { section, limit: 1 })).body, VisionModelListResponseSchema).data;
    if (!first?.next_cursor) throw new Error("Missing model catalog cursor.");
    expect(first.items).toEqual([{ model_id: model.model_id, name: model.name, model_type: model.model_type,
      input_size: model.input_size, label_count: model.labels.length }]);
    const page = envelope((await callMcp(client, McpToolName.QueryLabData, { section, cursor: first.next_cursor })).body, VisionModelListResponseSchema).data;
    expect(page).toMatchObject({ items: [{ name: "第二个模型", model_id: expect.any(String) }], next_cursor: null });
    expect(page!.items[0]!.model_id).not.toBe(model.model_id);
    const rejected = await env.runCli(["vision", "model", "list", "--cursor", first.next_cursor]);
    expect(rejected.code).toBe(1);
    const cli = await env.runCli(["vision", "model", "get", "--model-id", model.model_id]);
    expect(cli.code).toBe(0);
    expect(envelope(JSON.parse(cli.text), VisionModelResponseSchema).data).toEqual(model);
    expect(envelope((await callMcp(client, McpToolName.QueryLabData, { section, model_id: model.model_id })).body, VisionModelResponseSchema).data).toEqual(model);
    await env.stop(run);
  }, 60000);
  it("CLI 和 MCP 读取同一固定视觉项目版本", async () => {
    const env = current(), { resources } = await stageTitrationRuntime(env.runtime);
    const run = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const project = resources.projects[0]!;
    const { vision_project_id, vision_project_version } = project;
    const input = { section: McpLabDataSection.VisionProjects, vision_project_id, vision_project_version };
    const mcp = await callMcp(client, McpToolName.QueryLabData, input);
    const expected = { service_instance_id: run.found.service_instance_id, data: project };
    expect(mcp.result.isError).toBe(false);
    expect(envelope(mcp.body, VisionProjectResponseSchema)).toEqual(expected);
    const cli = await env.runCli(["vision", "project", "get", "--project-id", vision_project_id, "--version", String(vision_project_version)]);
    expect(cli.code).toBe(0);
    expect(envelope(JSON.parse(cli.text), VisionProjectResponseSchema)).toEqual(expected);
    const missing = await callMcp(client, McpToolName.QueryLabData, { ...input, vision_project_version: vision_project_version + 1 });
    expect(missing.body).toMatchObject({ status: 404, value: { error: { code: "NOT_FOUND" } } });
    const credentials = JSON.parse(await readFile(join(env.runtime, "credentials/access.json"), "utf8"));
    const denied = await fetch(`http://127.0.0.1:${run.found.port}/v1/vision/projects/${vision_project_id}/versions/${vision_project_version}`,
      { headers: { Authorization: `Bearer ${credentials.entries.vision.token}` }, signal: AbortSignal.timeout(10000) });
    expect(denied.status).toBe(403);
    await env.stop(run);
  }, 60000);
  it("CLI 和 MCP 预览视觉项目默认值与标签校验", async () => {
    const env = current(), { resources } = await stageTitrationRuntime(env.runtime);
    const resourcePath = join(env.runtime, "data/vision-resources.json"), baseline = await readFile(resourcePath);
    const run = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const { schema_version, name, end_points } = resources.projects[0]!.content;
    const project = { schema_version, name, end_points, recording: { save_images: true } };
    const expected = { ...resources.projects[0]!.content, recording: { ...resources.projects[0]!.content.recording, save_images: true } };
    const result = await callMcp(client, McpToolName.SaveVisionProject, { project });
    expect(result.result.isError).toBe(false);
    const preview = envelope(result.body, VisionProjectPreviewResponseSchema);
    expect(preview).toEqual({ service_instance_id: run.found.service_instance_id,
      data: { content: expected, model_ids: [resources.models[0]!.model_id] } });
    const file = join(env.runtime, "project-preview.json");
    await writeFile(file, JSON.stringify(project));
    const cli = await env.runCli(["vision", "project", "preview", "--project", file]);
    expect(cli.code).toBe(0);
    expect(envelope(JSON.parse(cli.text), VisionProjectPreviewResponseSchema)).toEqual(preview);
    const invalid = await callMcp(client, McpToolName.SaveVisionProject, { project: { ...project,
      end_points: [{ ...end_points[0], end_point_label_id: "absent" }] } });
    expect(invalid.body).toMatchObject({ status: 422, value: { error: { code: "VALIDATION_FAILED",
      details: [{ path: "/end_points/0/end_point_label_id", code: "INVALID_REFERENCE" }] } } });
    await env.stop(run);
    expect(await readFile(resourcePath)).toEqual(baseline);
  }, 60000);
  it("同一视觉项目的并发编辑只登记一版，旧版和新版本链重启可读", async () => {
    const env = current(), { resources } = await stageTitrationRuntime(env.runtime), base = resources.projects[0]!;
    const first = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const args = { mode: McpVisionProjectMode.NewVersion, service_instance_id: first.found.service_instance_id,
      vision_project_id: base.vision_project_id, expected_project_version: 1, reason: "更新项目", authorization_source: "测试" };
    const variants = ["编辑甲", "编辑乙"].map(name => ({ ...args, request_id: randomUUID(), project: { ...base.content, name } }));
    const save = async (input: typeof variants[number]) => envelope((await callMcp(client, McpToolName.SaveVisionProject, input)).body, ApiWriteResponseSchema);
    const replies = await Promise.all(variants.map(save));
    const winner = replies.findIndex(reply => reply.data?.status === RequestStatus.Succeeded);
    expect(winner).toBeGreaterThanOrEqual(0);
    const accepted = replies[winner]!, input = variants[winner]!;
    expect(accepted.data?.result).toMatchObject({ vision_project_id: base.vision_project_id, vision_project_version: 2 });
    expect(replies[1 - winner]).toMatchObject({ request_registered: false, error: { code: ApiErrorCode.PreconditionFailed } });
    expect(await save(input)).toEqual(accepted);
    expect(await save({ ...input, request_id: randomUUID(), vision_project_id: randomUUID() })).toMatchObject({ request_registered: false, error: { code: ApiErrorCode.NotFound } });
    const file = join(env.runtime, "视觉项目第三版.json"), third = { ...base.content, name: "编辑丙" };
    await writeFile(file, JSON.stringify(third));
    const cli = await env.runCli(["vision", "project", "new-version", "--project-id", base.vision_project_id, "--expected-project-version", "2", "--project", file,
      "--reason", args.reason, "--authorization-source", args.authorization_source, "--service-instance-id", args.service_instance_id, "--request-id", randomUUID()]);
    expect(cli.code).toBe(0);
    expect(envelope(JSON.parse(cli.text), ApiWriteResponseSchema).data?.result).toMatchObject({ vision_project_id: base.vision_project_id, vision_project_version: 3 });
    await env.stop(first);
    const restarted = await env.start(first.found.service_instance_id, { delayed_motion: false }), after = await env.connect();
    await ready(after);
    for (const [index, content] of [base.content, input.project, third].entries()) {
      const read = await callMcp(after, McpToolName.QueryLabData, { section: McpLabDataSection.VisionProjects,
        vision_project_id: base.vision_project_id, vision_project_version: index + 1 });
      expect(envelope(read.body, VisionProjectResponseSchema).data?.content).toEqual(content);
    }
    const list = await callMcp(after, McpToolName.QueryLabData, { section: McpLabDataSection.VisionProjects });
    expect(envelope(list.body, VisionProjectListResponseSchema).data?.items.filter(item => item.vision_project_id === base.vision_project_id))
      .toMatchObject([{ vision_project_version: 3, name: third.name }]);
    await env.stop(restarted);
  }, 60000);
  it("创建视觉项目去重，重启仍可固定引用", async () => {
    const env = current(), { resources, plan } = await stageTitrationRuntime(env.runtime);
    const resourcePath = join(env.runtime, "data/vision-resources.json"), baseline = await readFile(resourcePath);
    const first = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const project = { ...resources.projects[0]!.content, name: "新滴定项目" };
    const args = { mode: McpVisionProjectMode.Create, service_instance_id: first.found.service_instance_id, request_id: randomUUID(),
      project, reason: "登记项目", authorization_source: "测试授权" };
    const save = async () => envelope((await callMcp(client, McpToolName.SaveVisionProject, args)).body, ApiWriteResponseSchema).data;
    const created = await save();
    expect(created).toMatchObject({ status: "succeeded", request_registered: true, result: {
      vision_project_id: expect.any(String), vision_project_version: 1, content_hash: expect.stringMatching(/^[0-9a-f]{64}$/u), path: expect.any(String),
    } });
    expect(await save()).toEqual(created);
    const version = created?.result as { vision_project_id: string; vision_project_version: number; content_hash: string; path: string };
    const list = (cursor?: string) => callMcp(client, McpToolName.QueryLabData, { section: McpLabDataSection.VisionProjects,
      limit: resources.projects.length, ...(cursor && { cursor }) });
    const page = envelope((await list()).body, VisionProjectListResponseSchema).data!;
    expect(page.items[0]).toMatchObject({ vision_project_id: resources.projects[0]!.vision_project_id, name: resources.projects[0]!.content.name });
    expect(page.next_cursor).toBeTypeOf("string");
    const tail = envelope((await list(page.next_cursor!)).body, VisionProjectListResponseSchema).data!;
    expect(tail).toEqual({ next_cursor: null, items: [{ vision_project_id: version.vision_project_id, vision_project_version: 1, content_hash: version.content_hash,
      end_point_count: project.end_points.length, name: project.name }] });
    const file = join(env.runtime, "project-create.json");
    await writeFile(file, JSON.stringify({ ...project, name: "CLI 创建的项目" }));
    const cli = await env.runCli(["vision", "project", "create", "--project", file, "--service-instance-id", first.found.service_instance_id,
      "--request-id", randomUUID(), "--reason", "登记项目", "--authorization-source", "测试授权"]);
    expect(envelope(JSON.parse(cli.text), ApiWriteResponseSchema).data).toMatchObject({ status: "succeeded" });
    expect(envelope((await list(page.next_cursor!)).body, VisionProjectListResponseSchema).error?.code).toBe(ApiErrorCode.InvalidRequest);
    const revision = await callMcp(client, McpToolName.SaveVisionProject, { ...args, request_id: randomUUID(), mode: McpVisionProjectMode.NewVersion,
      expected_project_version: 1, vision_project_id: version.vision_project_id, project: { ...project, name: "修订后的滴定项目" } });
    expect(envelope(revision.body, ApiWriteResponseSchema).data?.result).toMatchObject({ vision_project_id: version.vision_project_id, vision_project_version: 2 });
    await env.stop(first);
    const second = await env.start(first.found.service_instance_id, { delayed_motion: false }), reconnected = await env.connect();
    await ready(reconnected);
    const directory = await env.runCli(["vision", "project", "list"]);
    expect(directory.code).toBe(0);
    expect(envelope(JSON.parse(directory.text), VisionProjectListResponseSchema).data?.items.map(row => row.name)).toContain("CLI 创建的项目");
    const { path, ...fixed } = version;
    expect(path).toBe(`/v1/vision/projects/${fixed.vision_project_id}/versions/1`);
    const { content_hash, ...identity } = fixed;
    const get = await callMcp(reconnected, McpToolName.QueryLabData, { section: McpLabDataSection.VisionProjects, ...identity });
    expect(envelope(get.body, VisionProjectResponseSchema).data).toEqual({ ...identity, content_hash, content: project });
    const preview = await callMcp(reconnected, McpToolName.ExecuteMoves, { ...plan, move_list: [{ ...plan.move_list[0], ...identity }] });
    expect(preview.result.isError).toBe(false);
    await env.stop(second);
    expect(await readFile(resourcePath)).toEqual(baseline);
  }, 90000);
  it("MCP 提交固定项目滴定并通过独立视觉进程完成", async () => {
    const env = current(), { plan, resources } = await stageTitrationRuntime(env.runtime);
    const running = await env.start(undefined, { delayed_motion: false }), client = await env.connect();
    await ready(client);
    const vision = launchSimulatedVision(env.runtime, 5);
    try {
      await vision.ready;
      const service_instance_id = running.found.service_instance_id, request_id = randomUUID();
      const args = { ...plan, confirm: true, async_exec: true, service_instance_id, request_id };
      const task_id = taskId((await callMcp(client, McpToolName.ExecuteMoves, args)).body);
      expect(taskId((await callMcp(client, McpToolName.ExecuteMoves, args)).body)).toBe(task_id);
      const result = await callMcp(client, McpToolName.GetExecutionStatus, { task_id, wait_timeout_ms: 30000 });
      expect(retainedTask(result.body).data).toMatchObject({ status: TaskStatus.Succeeded,
        budgets: [{ budget_nl: "5000000", used_steps: "200000", reserved_steps: "0" }] });
      const logs = await allTaskLogs(client, task_id);
      expect(logs.items.filter(item => item.event_type === JournalEventType.TaskAccepted)).toHaveLength(1);
      await env.stop(running);
      expect((await vision.exited)[0]).toBe(0);
      const saved = await persisted(env.runtime, task_id);
      expect(saved.task?.value).toMatchObject({ status: TaskStatus.Succeeded, acceptance_resources: resources });
      expect(saved.drug_inventory?.value.remaining).toEqual({ numerator: "5000000", denominator: "1" });
      expect(logs.items.some(item => item.event_id === saved.device?.value.liquid_path.last_completed_action?.event_id)).toBe(true);
    } finally {
      if (vision.child.exitCode === null && vision.child.signalCode === null) vision.child.kill();
      await vision.exited;
    }
  }, 120000);
  it("MCP真实滴加23步分10份并后洗两次，重启保留日志且累计扣减", async () => {
    const env = current(), running = await env.start(undefined, { delayed_motion: false }), client = await env.connect(); await ready(client);
    expect(envelope((await callMcp(client, McpToolName.GetLabDiagnostics)).body, ServiceResponseSchema).data)
      .toMatchObject({ hardware_verified: false, capabilities: { supported_actions: expect.arrayContaining([ActionType.Dropwise]) } });
    const plan = { move_list: [{ action: ActionType.Dropwise, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.000575, target_tube: 0, post_clean_count: 2 }], initial_volumes_ml: { "0": 0 } };
    const submissions = new Map<string, unknown>();
    const submit = async (connection: Client, instance: string, request_id: string) => {
      const accepted = await callMcp(connection, McpToolName.ExecuteMoves, { ...plan, confirm: true, async_exec: true, service_instance_id: instance, request_id });
      expect(accepted.result.isError).toBe(false);
      const task_id = taskId(accepted.body);
      const response = envelope(accepted.body, ApiWriteResponseSchema);
      expect(response).toMatchObject({ request_id, request_registered: true, data: { task_id,
        result: { task_id, mock: true, status: "accepted", task_version: 1, plan_revision: 1, progress_seq: 0 } } });
      if (submissions.has(request_id)) expect(response).toEqual(submissions.get(request_id)); else submissions.set(request_id, response);
      return task_id;
    };
    const readTask = async (connection: Client, task_id: string) => retainedTask((await callMcp(connection, McpToolName.GetExecutionStatus, { task_id })).body).data;
    const expected = { status: "succeeded", budgets: [{ budget_nl: "575", used_steps: "23", reserved_steps: "0" }], progress: { action: ActionType.Dropwise, stage: DropwiseStage.Done, completed: true,
      total_steps: "23", delivered_steps: "23", portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", deadline_at: null,
      clean_progress: { stage: CleanStage.Done, cycle_index: 1, cycle_count: 2 } } };
    const request_id = randomUUID(), task_id = await submit(client, running.found.service_instance_id, request_id);
    expect(await submit(client, running.found.service_instance_id, request_id)).toBe(task_id);
    await expect.poll(() => readTask(client, task_id), { timeout: 90000, interval: 200 }).toMatchObject(expected);
    const completed = await readTask(client, task_id), logs = await allTaskLogs(client, task_id);
    await env.stop(running); const first = await persisted(env.runtime, task_id);
    const restarted = await env.start(running.found.service_instance_id, { delayed_motion: false }), fresh = await env.connect(); await ready(fresh);
    expect(restarted.found.service_instance_id).not.toBe(running.found.service_instance_id);
    expect(await readTask(fresh, task_id)).toEqual(completed);
    expect((await allTaskLogs(fresh, task_id)).items).toEqual(logs.items);
    const next_id = await submit(fresh, restarted.found.service_instance_id, randomUUID()); expect(next_id).not.toBe(task_id);
    await expect.poll(() => readTask(fresh, next_id), { timeout: 90000, interval: 200 }).toMatchObject(expected);
    const next_logs = await allTaskLogs(fresh, next_id);
    await env.stop(restarted); const second = await persisted(env.runtime, next_id);
    expect(first.drug_inventory?.value.remaining).toEqual({ numerator: "9999425", denominator: "1" }); expect(second.drug_inventory?.value.remaining).toEqual({ numerator: "9998850", denominator: "1" });
    expect(first.clean_inventory?.value.remaining).toEqual({ numerator: "86500000", denominator: "1" }); expect(second.clean_inventory?.value.remaining).toEqual({ numerator: "73000000", denominator: "1" });
    for (const [index, saved] of [first, second].entries()) {
      expect(saved.task?.value).toMatchObject({ ...expected, snapshot: { actions: { dropwise_portions: 10 } } });
      expect(saved.device?.value).toMatchObject({ hardware_verified: false, resources: { Z: { position: { value: 0 } }, SYRINGE: { position: { value: 0 } }, WATER: { position: { value: 200000 } } },
        liquid_path: { syringe_contents: { value: { volume_nl: { numerator: "0", denominator: "1" } } }, last_completed_action: { action: ActionType.Dropwise, action_id: saved.task!.value.action_ids[0] } } });
      const event_id = saved.device?.value.liquid_path.last_completed_action?.event_id; expect(event_id).toBeDefined();
      const saved_logs = [logs, next_logs][index]!;
      expect(saved_logs.items.filter(item => item.event_id === event_id)).toHaveLength(1);
      expect(saved_logs.items.find(item => item.event_id === event_id)?.event_type).toBe(JournalEventType.DropwiseLifecycleCommitted);
      expect(saved_logs.items.filter(item => item.event_type === JournalEventType.TaskAccepted)).toHaveLength(1);
      expect(saved_logs.items.map(item => item.record_seq)).toEqual(saved_logs.items.map(item => item.record_seq).sort((left, right) => left - right));
      expect(saved.reset_records).toHaveLength(1); const reset = saved.reset_records[0]!;
      expect(reset.service_instance_id).toBe([running, restarted][index]!.found.service_instance_id); expect(reset.event_id).toBe(reset.payload.reset_event_id);
      expect(reset.payload.communication_generation).toBe(saved.device?.value.communication_generation);
      expect(reset.payload.changes[0].replacement.value.liquid_path.syringe_contents).toMatchObject({ knowledge: "known", basis: "simulation_declared", evidence_ids: [reset.event_id],
        value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } });
      expect(saved.water_inventory).toEqual(saved.clean_inventory); expect(saved.clean_inventory?.value.reserved).toEqual({ numerator: "0", denominator: "1" });
      expect(saved.drug_inventory?.value.reserved).toEqual({ numerator: "0", denominator: "1" });
    }
    expect(second.device?.value.communication_generation).not.toBe(first.device?.value.communication_generation);
    expect(second.reset_records[0]!.event_id).not.toBe(first.reset_records[0]!.event_id); await env.unchanged();
  }, 240000);
  it("正式服务重启后MCP读到中断及原进度，实验名额继续保留", async () => {
    const env = current(), first = await env.start(), client = await env.connect(); await ready(client);
    const request_id = randomUUID();
    const accepted = await callMcp(client, McpToolName.ExecuteMoves, { move_list: [{ action: ActionType.Wait, seconds: 3600 }],
      confirm: true, async_exec: true, service_instance_id: first.found.service_instance_id, request_id });
    const task_id = taskId(accepted.body);
    const readTask = async () => retainedTask((await callMcp(client, McpToolName.GetExecutionStatus, { task_id })).body).data;
    await expect.poll(readTask, { timeout: 10000, interval: 100 })
      .toMatchObject({ status: "running", progress: { action: "wait", deadline_at: expect.any(String) } });
    const progress = (await readTask())?.progress;
    expect(envelope((await callMcp(client, McpToolName.GetDeviceReconciliation)).body, ReconciliationListResponseSchema).data)
      .toEqual({ items: [], next_cursor: null });
    await env.disconnect(client);
    const replacement = await env.connect();
    const continuing = retainedTask((await callMcp(replacement, McpToolName.GetExecutionStatus, { task_id })).body).data;
    expect(continuing).toMatchObject({ status: "running" }); expect(continuing?.progress).toEqual(progress);
    await env.stop(first);
    const restarted = await env.start(first.found.service_instance_id), fresh = await env.connect(); await ready(fresh);
    expect(envelope((await callMcp(fresh, McpToolName.GetLabDiagnostics)).body, ServiceResponseSchema)).toMatchObject({ data: {
      device_ready: false, capabilities: { supported_actions: [ActionType.Wait] } } });
    const interrupted = await callMcp(fresh, McpToolName.GetExecutionStatus, { task_id, wait_timeout_ms: 1000 });
    expect(interrupted.result.isError).toBe(false);
    expect(interrupted.body).toMatchObject({ return_reason: "terminal", fresh: true });
    const recovered = retainedTask(interrupted.body).data;
    expect(recovered).toMatchObject({ task_id, status: "interrupted", execution_blocked: "RECOVERY_REQUIRED" });
    expect(recovered?.progress).toEqual(progress);
    const cases = envelope((await callMcp(fresh, McpToolName.GetDeviceReconciliation)).body, ReconciliationListResponseSchema).data;
    expect(cases).toMatchObject({ items: [{ status: ReconciliationStatus.Open }], next_cursor: null });
    const reconciliation_id = cases!.items[0]!.reconciliation_id;
    const detail = envelope((await callMcp(fresh, McpToolName.GetDeviceReconciliation, { reconciliation_id })).body, ReconciliationResponseSchema);
    expect(detail.data).toMatchObject({ ...cases!.items[0], tasks: [{ task_id, task_version: recovered?.task_version, status: TaskStatus.Interrupted }] });
    const cli = await env.runCli(["reconciliation", "get", "--reconciliation-id", reconciliation_id]);
    expect(cli.code).toBe(0);
    expect(envelope(JSON.parse(cli.text), ReconciliationResponseSchema)).toEqual(detail);
    const credentials = JSON.parse(await readFile(join(env.runtime, "credentials/access.json"), "utf8"));
    const denied = await fetch(`http://127.0.0.1:${restarted.found.port}/v1/reconciliations/${reconciliation_id}`,
      { headers: { Authorization: `Bearer ${credentials.entries.vision.token}` }, signal: AbortSignal.timeout(10000) });
    expect(denied.status).toBe(403);
    const stale = await callMcp(fresh, McpToolName.SubmitDeviceReconciliation, {
      reconciliation_id, service_instance_id: restarted.found.service_instance_id,
      expected_reconciliation_version: cases!.items[0]!.version + 1, expected_device_state_version: cases!.items[0]!.device_state_version,
      observations: [{ kind: ReconciliationItemKind.HistoricalEffect, operation_id: randomUUID(),
        basis: ReconciliationBasis.OperatorDeclared, disposition: HistoricalEffectDisposition.UnreconstructableAcknowledged,
        observed_at: new Date().toISOString(), note: "过期版本验证", evidence_ids: [] }],
      reason: "核对版本验证", authorization_source: "测试授权",
    });
    expect(stale.result.isError).toBe(true);
    expect(stale.body).toMatchObject({ status: 409, value: { request_registered: false, error: { code: "PRECONDITION_FAILED" } } });
    const busy = await callMcp(fresh, McpToolName.ExecuteMoves, { ...wait_plan, confirm: true, service_instance_id: restarted.found.service_instance_id });
    expect(busy.result.isError).toBe(true);
    expect(busy.body).toMatchObject({ value: { request_registered: false, error: { code: "EXPERIMENT_BUSY" } } });
    expect((await callMcp(fresh, McpToolName.GetRequestStatus, { request_id })).body).toMatchObject({ value: { error: { code: "NOT_FOUND" } } });
    const closed = await callMcp(fresh, McpToolName.SubmitDeviceReconciliation, {
      reconciliation_id, service_instance_id: restarted.found.service_instance_id,
      expected_reconciliation_version: cases!.items[0]!.version, expected_device_state_version: cases!.items[0]!.device_state_version,
      finalize: true, observations: [], reason: "确认等待任务已中断", authorization_source: "测试授权",
    });
    expect(closed.result.isError).toBe(false);
    expect(envelope(closed.body, ApiWriteResponseSchema).data).toMatchObject({ status: "succeeded", result: { status: ReconciliationStatus.Resolved } });
    await env.stop(restarted);
    expect((await persisted(env.runtime, task_id)).task?.value.progress).toEqual(progress);
    await env.unchanged();
  }, 180000);
});
