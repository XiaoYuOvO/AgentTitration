import { randomUUID } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Static, TObject, TSchema } from "@sinclair/typebox";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { LabDataApplication } from "../lab-data/application.js";
import { clientError, connectMcp, confirmedPost as postConfirmed, type Connect } from "../service-client.js";
import { DeviceListResponseSchema, LayoutResponseSchema, VisionProjectPreviewResponseSchema, RequestResponseSchema, ServiceResponseSchema, ApiWriteResponseSchema, TaskLogsResponseSchema, VisionResultsResponseSchema, VisionArtifactListResponseSchema } from "../../../contracts/src/service-http.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { ClientResultKind, HttpMethod } from "../../../shared-service/src/infrastructure/client/http-client.js";
import { DiagnosticsSchema, ExecuteMovesSchema, ExecutionStatusSchema, McpAdapterCode, McpAdapterError,
  McpReturnReason, McpToolName, RequestStatusSchema, McpDetail, McpDiagnosticSection, StatusDetailSchema, LogsDetailSchema, VisionResultsDetailSchema, ArtifactsDetailSchema } from "./schemas.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import type { TaskControlOperation } from "../../../contracts/src/task-control.js";
import { NewVisionProjectVersionSchema, CreateVisionProjectSchema, GetDeviceReconciliationSchema, McpVisionProjectMode, PreviewVisionProjectSchema, QueryLabDataSchema, ResumeControlSchema,
  ReviseTitrationBudgetSchema, SaveVisionProjectSchema, SubmitDeviceReconciliationSchema, WaitControlSchema } from "./schemas.js";
import type { JsonObject } from "../../../contracts/src/runtime.js";
import { LabImportFileSchema } from "../../../contracts/src/lab-data-import.js";
import { ExportLabDataSchema, EditLabDataSchema, McpLabEditMode } from "./schemas.js";
import { LayoutGetInputSchema } from "../../../contracts/src/layout-query.js";
import { ConfigResponseSchema, ReconciliationListResponseSchema, ReconciliationResponseSchema, StorageDiagnosticResponseSchema } from "../../../contracts/src/service-http.js";
import { DiagnosticView } from "../../../contracts/src/storage-fault-diagnostics.js";
import { waitForTask } from "./task-wait.js";
import type { McpConnection } from "./task-wait.js";

import { previewPlan, type PlanApplication } from "../plans/application.js";
import { SavePlanSchema, QueryPlansSchema } from "../plans/inputs.js";

function planInput(input: Static<typeof ExecuteMovesSchema>) {
  return { move_list: input.move_list, initial_volumes_ml: input.initial_volumes_ml ?? {} };
}
function text(value: object, isError = false): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }], isError };
}
function response<T extends { kind: ClientResultKind; status?: number | null; connection_error?: unknown; return_reason?: McpReturnReason }>(value: T): CallToolResult {
  if (value.return_reason === McpReturnReason.WaitTimeout) return text(value);
  return text(value, value.kind === ClientResultKind.Failure || value.connection_error !== undefined
    || value.status === undefined || value.status === null || value.status >= 400);
}
abstract class ValidatedHandler<S extends TSchema> {
  readonly validate;
  constructor(readonly schema: S, protected readonly connect: Connect) { this.validate = createValidator(schema); }
  abstract execute(input: Static<S>, signal: AbortSignal): Promise<CallToolResult>;
  async call(raw: unknown, signal: AbortSignal): Promise<CallToolResult> {
    const checked = this.validate(raw);
    if (!checked.valid) return text({ error: { code: McpAdapterCode.InvalidArguments, issues: checked.issues } }, true);
    if (signal.aborted) return text({ error: { code: McpAdapterCode.Cancelled } }, true);
    return this.execute(checked.value, signal);
  }
}
abstract class ToolHandler<S extends TSchema & Pick<TObject, "type">> extends ValidatedHandler<S> {
  abstract readonly name: McpToolName;
  abstract readonly description: string;
}
class SavePlanTool extends ToolHandler<typeof SavePlanSchema> {
  readonly name = McpToolName.SaveExperimentPlan;
  readonly description = "创建或修订具名实验计划草稿。按当前布局预览，成功后保存步骤和初始液量，返回版本、逐管预算和各步实际绑定的来源/批次，可在实验工作台打开。仅保存，无需执行授权。";
  constructor(connect: Connect, private readonly plans: PlanApplication) { super(SavePlanSchema, connect); }
  override async execute(input: Static<typeof SavePlanSchema>, signal: AbortSignal) {
    const result = await this.plans.save(input, signal);
    return text(result.value, !result.ok);
  }
}
class QueryPlansTool extends ToolHandler<typeof QueryPlansSchema> {
  readonly name = McpToolName.QueryExperimentPlans;
  readonly description = "列出已保存的计划草稿，或按完整名称读取目的、资源说明、步骤、初始液量和当前修订。";
  constructor(connect: Connect, private readonly plans: PlanApplication) { super(QueryPlansSchema, connect); }
  override async execute(input: Static<typeof QueryPlansSchema>) {
    const result = await this.plans.query(input);
    return text(result.value, !result.ok);
  }
}
class ExecuteMovesTool extends ToolHandler<typeof ExecuteMovesSchema> {
  readonly name = McpToolName.ExecuteMoves;
  readonly description = "预览计划，或确认执行模拟任务；返回任务、请求标识和等待结果。";
  constructor(connect: Connect) { super(ExecuteMovesSchema, connect); }
  override async execute(input: Static<typeof ExecuteMovesSchema>, signal: AbortSignal): Promise<CallToolResult> {
    const request_id = input.confirm ? input.request_id ?? randomUUID() : null;
    try { return await this.executeConnected(await this.connect(), input, request_id, signal); }
    catch (error) { return failure(error, request_id); }
  }
  private async executeConnected(connection: McpConnection, input: Static<typeof ExecuteMovesSchema>, request_id: string | null,
    signal: AbortSignal): Promise<CallToolResult> {
    if (request_id === null) {
      const result = await previewPlan(connection, input);
      return response({ ...result, return_reason: McpReturnReason.Preview });
    }
    if (input.service_instance_id?.toLowerCase() !== connection.service_instance_id.toLowerCase()) throw new McpAdapterError(McpAdapterCode.InstanceMismatch);
    if (signal.aborted) throw new McpAdapterError(McpAdapterCode.Cancelled);
    return this.submitAndWait(connection, input, request_id, signal);
  }
  private async submitAndWait(connection: McpConnection, input: Static<typeof ExecuteMovesSchema>, request_id: string,
    signal: AbortSignal): Promise<CallToolResult> {
    const plan = planInput(input);
    const accepted = await connection.client.request({ method: HttpMethod.Post, path: "/tasks", body: { ...plan, confirm: true, mock: input.mock ?? true },
      request_id, response_schema: ApiWriteResponseSchema, timeout_ms: 10000 });
    if (accepted.kind === ClientResultKind.Failure || !accepted.value.data?.task_id) return response({ ...accepted, request_id });
    if (input.async_exec || input.wait_timeout_ms === 0) return response({ ...accepted, request_id, return_reason: McpReturnReason.Accepted });
    const result = await waitForTask(connection, accepted.value.data.task_id, input.wait_timeout_ms ?? 30000, signal);
    return response({ ...result, request_id, acceptance: accepted.value.data });
  }
}
class StatusDetailHandler {
  constructor(private readonly connect: Connect) {}
  async execute(input: Static<typeof StatusDetailSchema>, signal: AbortSignal): Promise<CallToolResult> {
    return response(await waitForTask(await this.connect(), input.task_id.toLowerCase(), input.wait_timeout_ms ?? 0, signal));
  }
}
class TaskPageDetailHandler {
  constructor(private readonly connect: Connect, private readonly path: string, private readonly schema: typeof TaskLogsResponseSchema | typeof VisionResultsResponseSchema | typeof VisionArtifactListResponseSchema) {}
  async execute(input: Static<typeof LogsDetailSchema | typeof VisionResultsDetailSchema | typeof ArtifactsDetailSchema>): Promise<CallToolResult> {
    const { client } = await this.connect(), query = new URLSearchParams();
    if (input.limit !== undefined) query.set("limit", String(input.limit));
    if (input.cursor !== undefined) query.set("cursor", input.cursor);
    return response({ ...await client.request({ method: HttpMethod.Get, path: `/tasks/${input.task_id.toLowerCase()}/${this.path}${query.size ? `?${query}` : ""}`,
      response_schema: this.schema, timeout_ms: 10000 }), task_id: input.task_id.toLowerCase() });
  }
}
class ExecutionStatusTool extends ToolHandler<typeof ExecutionStatusSchema> {
  readonly name = McpToolName.GetExecutionStatus;
  readonly description = "查询或等待指定任务状态，分页读取任务日志、视觉终点结果或产物索引。";
  private readonly details;
  constructor(connect: Connect) {
    super(ExecutionStatusSchema, connect);
    this.details = Object.freeze({ [McpDetail.Status]: new StatusDetailHandler(connect), [McpDetail.Logs]: new TaskPageDetailHandler(connect, "logs", TaskLogsResponseSchema),
      [McpDetail.Artifacts]: new TaskPageDetailHandler(connect, "artifacts", VisionArtifactListResponseSchema),
      [McpDetail.VisionResults]: new TaskPageDetailHandler(connect, "vision-results", VisionResultsResponseSchema) });
  }
  override execute(input: Static<typeof ExecutionStatusSchema>, signal: AbortSignal): Promise<CallToolResult> {
    if (input.detail === McpDetail.Logs || input.detail === McpDetail.VisionResults || input.detail === McpDetail.Artifacts) return this.details[input.detail].execute(input);
    return this.details[McpDetail.Status].execute(input, signal);
  }
}
class RequestStatusTool extends ToolHandler<typeof RequestStatusSchema> {
  readonly name = McpToolName.GetRequestStatus;
  readonly description = "用原请求标识查询当前服务进程保存的受理结果。";
  constructor(connect: Connect) { super(RequestStatusSchema, connect); }
  override async execute(input: Static<typeof RequestStatusSchema>): Promise<CallToolResult> {
    const { client } = await this.connect();
    return response(await client.request({ method: HttpMethod.Get,
      path: `/requests/${input.purpose ?? ClientPurpose.Mcp}/${input.request_id.toLowerCase()}`, response_schema: RequestResponseSchema, timeout_ms: 10000 }));
  }
}
class DiagnosticsTool extends ToolHandler<typeof DiagnosticsSchema> {
  readonly name = McpToolName.GetLabDiagnostics;
  readonly description = "查询服务及设备状态、权威存储故障记录或证据缓冲计数。";
  private readonly sections = Object.freeze({
    [McpDiagnosticSection.Config]: (client: McpConnection["client"]) => client.request({ method: HttpMethod.Get, path: "/config", response_schema: ConfigResponseSchema, timeout_ms: 10000 }),
    [McpDiagnosticSection.Service]: (client: McpConnection["client"]) => client.request({ method: HttpMethod.Get, path: "/service", response_schema: ServiceResponseSchema, timeout_ms: 10000 }),
    [McpDiagnosticSection.Devices]: (client: McpConnection["client"]) => client.request({ method: HttpMethod.Get, path: "/devices", response_schema: DeviceListResponseSchema, timeout_ms: 10000 }),
    [McpDiagnosticSection.Records]: (client: McpConnection["client"]) => this.storageDiagnostics(client, DiagnosticView.Records),
    [McpDiagnosticSection.Metrics]: (client: McpConnection["client"]) => this.storageDiagnostics(client, DiagnosticView.Metrics),
  });
  constructor(connect: Connect) { super(DiagnosticsSchema, connect); }
  private storageDiagnostics(client: McpConnection["client"], view: DiagnosticView) {
    return client.request({ method: HttpMethod.Get, path: `/diagnostics?view=${view}`,
      response_schema: StorageDiagnosticResponseSchema, timeout_ms: 10000 });
  }
  override async execute(input: Static<typeof DiagnosticsSchema>): Promise<CallToolResult> {
    const { client } = await this.connect();
    return response(await this.sections[input.section ?? McpDiagnosticSection.Service](client));
  }
}
class LayoutTool extends ToolHandler<typeof LayoutGetInputSchema> {
  readonly name = McpToolName.QueryLabLayout;
  readonly description = "读取本次执行模式的有效布局（模拟模式为模拟快照）或指定任务的固定布局。规划用这里的管位与固定液源绑定。";
  constructor(connect: Connect) { super(LayoutGetInputSchema, connect); }
  override async execute(input: Static<typeof LayoutGetInputSchema>): Promise<CallToolResult> {
    const { client } = await this.connect(), query = new URLSearchParams();
    if (input.task_id !== undefined) query.set("task_id", input.task_id.toLowerCase());
    if (input.limit !== undefined) query.set("limit", String(input.limit));
    if (input.cursor !== undefined) query.set("cursor", input.cursor);
    return response(await client.request({ method: HttpMethod.Get, path: `/layout${query.size ? `?${query}` : ""}`,
      response_schema: LayoutResponseSchema, timeout_ms: 10000 }));
  }
}
class ReconciliationTool extends ToolHandler<typeof GetDeviceReconciliationSchema> {
  readonly name = McpToolName.GetDeviceReconciliation;
  readonly description = "读取核对案例和未决影响。";
  constructor(connect: Connect) { super(GetDeviceReconciliationSchema, connect); }
  override async execute(input: Static<typeof GetDeviceReconciliationSchema>): Promise<CallToolResult> {
    const { client } = await this.connect();
    if ("reconciliation_id" in input) {
      return response(await client.request({ method: HttpMethod.Get, path: `/reconciliations/${input.reconciliation_id.toLowerCase()}`,
        response_schema: ReconciliationResponseSchema, timeout_ms: 10000 }));
    }
    const params = new URLSearchParams();
    if (input.scope !== undefined) params.set("scope", input.scope);
    if (input.limit !== undefined) params.set("limit", String(input.limit));
    if (input.cursor !== undefined) params.set("cursor", input.cursor);
    return response(await client.request({ method: HttpMethod.Get, path: `/reconciliations${params.size ? `?${params}` : ""}`,
      response_schema: ReconciliationListResponseSchema, timeout_ms: 10000 }));
  }
}
class SubmitReconciliationTool extends ToolHandler<typeof SubmitDeviceReconciliationSchema> {
  readonly name = McpToolName.SubmitDeviceReconciliation;
  readonly description = "登记历史影响的人工处置，或结案纯等待中断。";
  constructor(connect: Connect) { super(SubmitDeviceReconciliationSchema, connect); }
  override async execute(input: Static<typeof SubmitDeviceReconciliationSchema>, signal: AbortSignal): Promise<CallToolResult> {
    const { reconciliation_id, service_instance_id: expected, request_id: provided, ...body } = input;
    const request_id = (provided ?? randomUUID()).toLowerCase();
    try {
      const { client, service_instance_id } = await this.connect();
      if (expected.toLowerCase() !== service_instance_id.toLowerCase()) throw new McpAdapterError(McpAdapterCode.InstanceMismatch);
      if (signal.aborted) throw new McpAdapterError(McpAdapterCode.Cancelled);
      const result = await client.request({ method: HttpMethod.Post, path: `/reconciliations/${reconciliation_id.toLowerCase()}/observations`,
        request_id, body, response_schema: ApiWriteResponseSchema, timeout_ms: 10000 });
      return response({ ...result, request_id });
    } catch (error) { return failure(error, request_id); }
  }
}

abstract class McpModeHandler<T> {
  constructor(protected readonly connect: Connect) {}
  abstract execute(input: T, signal: AbortSignal): Promise<CallToolResult>;
}
class ImportLabDataTool extends ToolHandler<typeof LabImportFileSchema> {
  readonly name = McpToolName.ImportLabData;
  readonly description = "从本地 JSON 或 XLSX 文件预览现场数据修改，明确授权后向指定服务实例提交。";
  constructor(connect: Connect, private readonly data: LabDataApplication) { super(LabImportFileSchema, connect); }
  override async execute(input: Static<typeof LabImportFileSchema>, signal: AbortSignal) {
    const result = input.mode === McpLabEditMode.Commit ? await this.data.commitImport(input, signal) : await this.data.previewImport(input, signal);
    return text(result.value, !result.ok);
  }
}
class ExportLabDataTool extends ToolHandler<typeof ExportLabDataSchema> {
  readonly name = McpToolName.ExportLabData;
  readonly description = "将指定分区的现场数据导出为 JSON 或 XLSX 文件，返回保存路径及基线回执。";
  constructor(connect: Connect, private readonly data: LabDataApplication) { super(ExportLabDataSchema, connect); }
  override async execute(input: Static<typeof ExportLabDataSchema>, signal: AbortSignal) {
    const result = await this.data.exportData(input, signal);
    return text(result.value, !result.ok);
  }
}
class EditLabDataTool extends ToolHandler<typeof EditLabDataSchema> {
  readonly name = McpToolName.EditLabData;
  readonly description = "预览药品、批次、来源、布局及现场库存盘点、补充和换批，明确授权后可提交整组修改。";
  constructor(connect: Connect, private readonly data: LabDataApplication) { super(EditLabDataSchema, connect); }
  override async execute(input: Static<typeof EditLabDataSchema>, signal: AbortSignal) {
    const result = input.mode === McpLabEditMode.Commit ? await this.data.commitChanges(input, signal) : await this.data.previewChanges(input);
    return text(result.value, !result.ok);
  }
}
class QueryLabDataTool extends ToolHandler<typeof QueryLabDataSchema> {
  readonly name = McpToolName.QueryLabData;
  readonly description = "查询现场药品、批次、来源、库存与布局，或读取字段契约、视觉项目和模型。现场布局与模拟执行快照分别维护。";
  constructor(connect: Connect, private readonly data: LabDataApplication) { super(QueryLabDataSchema, connect); }
  override async execute(input: Static<typeof QueryLabDataSchema>) {
    const result = await this.data.query(input);
    return text(result.value, !result.ok);
  }
}
class VisionProjectPreviewHandler extends McpModeHandler<Static<typeof PreviewVisionProjectSchema>> {
  override async execute(input: Static<typeof PreviewVisionProjectSchema>): Promise<CallToolResult> {
    const { client } = await this.connect();
    return response(await client.request({ method: HttpMethod.Post, path: "/vision/projects/preview", body: input.project,
      response_schema: VisionProjectPreviewResponseSchema, timeout_ms: 10000 }));
  }
}
class VisionProjectCreateHandler extends McpModeHandler<Static<typeof CreateVisionProjectSchema>> {
  override async execute(input: Static<typeof CreateVisionProjectSchema>, signal: AbortSignal): Promise<CallToolResult> {
    const { project, reason, authorization_source } = input;
    return confirmedPost(this.connect, "/vision/projects", { project, reason, authorization_source }, input, signal);
  }
}
class NewVisionProjectVersionHandler extends McpModeHandler<Static<typeof NewVisionProjectVersionSchema>> {
  override execute(input: Static<typeof NewVisionProjectVersionSchema>, signal: AbortSignal) {
    const { project, reason, authorization_source, expected_project_version, vision_project_id } = input;
    return confirmedPost(this.connect, `/vision/projects/${vision_project_id.toLowerCase()}/versions`,
      { project, reason, authorization_source, expected_project_version }, input, signal);
  }
}
async function confirmedPost(connect: Connect, path: string, body: JsonObject, input: { service_instance_id: string; request_id?: string },
  signal: AbortSignal): Promise<CallToolResult> {
  const result = await postConfirmed(connect, path, body, input, signal);
  return text(result.value, !result.ok);
}
class SaveVisionProjectTool extends ToolHandler<typeof SaveVisionProjectSchema> {
  readonly name = McpToolName.SaveVisionProject;
  readonly description = "预览、创建视觉项目或登记新的固定版本。";
  private readonly modes;
  constructor(connect: Connect) {
    super(SaveVisionProjectSchema, connect);
    this.modes = Object.freeze({ [McpVisionProjectMode.Preview]: new VisionProjectPreviewHandler(connect),
      [McpVisionProjectMode.Create]: new VisionProjectCreateHandler(connect), [McpVisionProjectMode.NewVersion]: new NewVisionProjectVersionHandler(connect) });
  }
  override execute(input: Static<typeof SaveVisionProjectSchema>, signal: AbortSignal): Promise<CallToolResult> {
    if (input.mode === McpVisionProjectMode.NewVersion) return this.modes[input.mode].execute(input, signal);
    return input.mode === McpVisionProjectMode.Create ? this.modes[input.mode].execute(input, signal)
      : this.modes[input.mode ?? McpVisionProjectMode.Preview].execute(input);
  }
}
class WaitControlTool extends ToolHandler<typeof WaitControlSchema> {
  constructor(connect: Connect, readonly name: McpToolName, private readonly operation: TaskControlOperation, readonly description: string) {
    super(WaitControlSchema, connect);
  }

  override execute(input: Static<typeof WaitControlSchema>, signal: AbortSignal): Promise<CallToolResult> {
    return submitTaskControl(this.connect, input, this.operation, signal);
  }
}
class ResumeExecutionTool extends ToolHandler<typeof ResumeControlSchema> {
  readonly name = McpToolName.ResumeExecution;
  readonly description = "恢复任务。滴定恢复及滴加余液处置需计划修订和暂停标识。处置已知余液时需明确授权并提交现场清空声明。";
  constructor(connect: Connect) { super(ResumeControlSchema, connect); }
  override execute(input: Static<typeof ResumeControlSchema>, signal: AbortSignal): Promise<CallToolResult> {
    return submitTaskControl(this.connect, input, TaskCommitOperation.Resume, signal);
  }
}
class ReviseTitrationBudgetTool extends ToolHandler<typeof ReviseTitrationBudgetSchema> {
  readonly name = McpToolName.ReviseTitrationBudget;
  readonly description = "声明当前目标管液量并追加滴定预算。";
  constructor(connect: Connect) { super(ReviseTitrationBudgetSchema, connect); }
  override execute(input: Static<typeof ReviseTitrationBudgetSchema>, signal: AbortSignal): Promise<CallToolResult> {
    return submitTaskControl(this.connect, input, "budget-revisions", signal);
  }
}
type ControlInput = Static<typeof ResumeControlSchema> | Static<typeof ReviseTitrationBudgetSchema>;
async function submitTaskControl(connect: Connect, input: ControlInput, operation: TaskControlOperation | "budget-revisions", signal: AbortSignal): Promise<CallToolResult> {
  const { task_id, service_instance_id: expectedInstance, request_id: providedId, ...body } = input;
  const request_id = (providedId ?? randomUUID()).toLowerCase();
  try {
    const { client, service_instance_id } = await connect();
    if (expectedInstance.toLowerCase() !== service_instance_id.toLowerCase()) throw new McpAdapterError(McpAdapterCode.InstanceMismatch);
    if (signal.aborted) throw new McpAdapterError(McpAdapterCode.Cancelled);
    const result = await client.request({ method: HttpMethod.Post, path: `/tasks/${task_id.toLowerCase()}/${operation}`,
      body, request_id, response_schema: ApiWriteResponseSchema, timeout_ms: 10000 });
    return response({ ...result, request_id });
  } catch (error) { return failure(error, request_id); }
}
function failure(error: unknown, request_id: string | null = null): CallToolResult {
  return text(clientError(error, request_id), true);
}
function modelInputSchema<T extends TSchema>(schema: T): T {
  const copy = structuredClone(schema);
  function normalize(node: unknown): void {
    if (!node || typeof node !== "object") return;
    if ("items" in node && Array.isArray(node.items) && node.items.length === 1) {
      node.items = node.items[0];
      Reflect.deleteProperty(node, "additionalItems");
    }
    Object.values(node).forEach(normalize);
  }
  normalize(copy);
  return copy;
}
export function createMcpServer(runtime: string): Server {
  let pending: Promise<McpConnection> | undefined;
  const connect: Connect = () => pending ??= connectMcp(runtime).catch(error => { pending = undefined; throw error; });
  const data = new LabDataApplication(connect, runtime);
  const handlers = Object.freeze({
    [McpToolName.SaveExperimentPlan]: new SavePlanTool(connect, data.plans),
    [McpToolName.QueryExperimentPlans]: new QueryPlansTool(connect, data.plans),
    [McpToolName.ExecuteMoves]: new ExecuteMovesTool(connect),
    [McpToolName.GetExecutionStatus]: new ExecutionStatusTool(connect),
    [McpToolName.GetRequestStatus]: new RequestStatusTool(connect),
    [McpToolName.GetLabDiagnostics]: new DiagnosticsTool(connect),
    [McpToolName.PauseExecution]: new WaitControlTool(connect, McpToolName.PauseExecution, TaskCommitOperation.Pause, "请求暂停任务，在当前动作允许的边界生效。"),
    [McpToolName.ResumeExecution]: new ResumeExecutionTool(connect),
    [McpToolName.CancelExecution]: new WaitControlTool(connect, McpToolName.CancelExecution, TaskCommitOperation.Cancel, "请求取消任务，在当前动作允许的边界结束执行。"),
    [McpToolName.ReviseTitrationBudget]: new ReviseTitrationBudgetTool(connect),
    [McpToolName.QueryLabLayout]: new LayoutTool(connect),
    [McpToolName.ImportLabData]: new ImportLabDataTool(connect, data),
    [McpToolName.ExportLabData]: new ExportLabDataTool(connect, data),
    [McpToolName.EditLabData]: new EditLabDataTool(connect, data),
    [McpToolName.QueryLabData]: new QueryLabDataTool(connect, data),
    [McpToolName.SaveVisionProject]: new SaveVisionProjectTool(connect),
    [McpToolName.GetDeviceReconciliation]: new ReconciliationTool(connect),
    [McpToolName.SubmitDeviceReconciliation]: new SubmitReconciliationTool(connect),
  } satisfies Record<McpToolName, ToolHandler<TSchema & Pick<TObject, "type">>>);
  const tools = Object.values(handlers).map(handler => ({
    name: handler.name, description: handler.description, inputSchema: modelInputSchema(handler.schema),
  }));
  const closed = new AbortController();
  const server = new Server({ name: "agent-titration", version: "0.1.0-dev.0" }, { capabilities: { tools: {} } });
  server.onclose = () => { closed.abort(); };
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const name = request.params.name;
    if (!Object.hasOwn(handlers, name)) return text({ error: { code: McpAdapterCode.UnknownTool } }, true);
    const handler = handlers[name as keyof typeof handlers];
    try { return await handler.call(request.params.arguments ?? {}, AbortSignal.any([extra.signal, closed.signal])); }
    catch (error) { return failure(error); }
  });
  return server;
}
