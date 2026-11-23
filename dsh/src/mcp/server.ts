import { randomUUID } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Static, TObject, TSchema } from "@sinclair/typebox";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { LabDataSchemaResponseSchema } from "../../../contracts/src/service-http.js";
import { visionListPath } from "../../../contracts/src/vision-project-query.js";
import { VisionCapabilitiesResponseSchema, VisionProjectListResponseSchema, DeviceListResponseSchema, LayoutResponseSchema, VisionModelResponseSchema, VisionModelListResponseSchema, VisionProjectResponseSchema, VisionProjectPreviewResponseSchema, PlanPreviewResponseSchema, RequestResponseSchema, ServiceResponseSchema, ApiWriteResponseSchema, TaskLogsResponseSchema } from "../../../contracts/src/service-http.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { ClientResultKind, HttpMethod } from "../../../shared-service/src/infrastructure/client/http-client.js";
import { createLocalServiceClient, LocalServiceClientError } from "../../../shared-service/src/infrastructure/client/local-service-client.js";
import { DiagnosticsSchema, ExecuteMovesSchema, ExecutionStatusSchema, McpAdapterCode, McpAdapterError,
  McpReturnReason, McpToolName, RequestStatusSchema, McpDetail, McpDiagnosticSection, StatusDetailSchema, LogsDetailSchema } from "./schemas.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import type { TaskControlOperation } from "../../../contracts/src/task-control.js";
import { NewVisionProjectVersionSchema, CreateVisionProjectSchema, GetDeviceReconciliationSchema, McpLabDataSection, McpVisionProjectMode, PreviewVisionProjectSchema, QueryLabDataSchema, ResumeControlSchema,
  ReviseTitrationBudgetSchema, SaveVisionProjectSchema, SubmitDeviceReconciliationSchema, WaitControlSchema } from "./schemas.js";
import type { JsonObject } from "../../../contracts/src/runtime.js";
import { LabImportFileSchema } from "../../../contracts/src/lab-data-import.js";
import { importLabFile } from "../../../shared-service/src/infrastructure/client/lab-import.js";
import { exportLabData } from "../../../shared-service/src/infrastructure/client/lab-export.js";
import { ExportLabDataSchema, EditLabDataSchema, McpLabEditMode } from "./schemas.js";
import { LabChangesPreviewResponseSchema } from "../../../contracts/src/service-http.js";
import { catalogQueryPath } from "../../../contracts/src/lab-catalog-query.js";
import { CatalogResponseSchema } from "../../../contracts/src/service-http.js";
import { LayoutGetInputSchema } from "../../../contracts/src/layout-query.js";
import { ConfigResponseSchema, ReconciliationListResponseSchema, ReconciliationResponseSchema, StorageDiagnosticResponseSchema } from "../../../contracts/src/service-http.js";
import { DiagnosticView } from "../../../contracts/src/storage-fault-diagnostics.js";
import { waitForTask } from "./task-wait.js";
import type { McpConnection } from "./task-wait.js";

type Connect = () => Promise<McpConnection>;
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
      const result = await connection.client.request({ method: HttpMethod.Post, path: "/plans/preview",
        body: planInput(input), response_schema: PlanPreviewResponseSchema, timeout_ms: 10000 });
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
class LogsDetailHandler {
  constructor(private readonly connect: Connect) {}
  async execute(input: Static<typeof LogsDetailSchema>): Promise<CallToolResult> {
    const { client } = await this.connect(), query = new URLSearchParams();
    if (input.limit !== undefined) query.set("limit", String(input.limit));
    if (input.cursor !== undefined) query.set("cursor", input.cursor);
    return response({ ...await client.request({ method: HttpMethod.Get, path: `/tasks/${input.task_id.toLowerCase()}/logs${query.size ? `?${query}` : ""}`,
      response_schema: TaskLogsResponseSchema, timeout_ms: 10000 }), task_id: input.task_id.toLowerCase() });
  }
}
class ExecutionStatusTool extends ToolHandler<typeof ExecutionStatusSchema> {
  readonly name = McpToolName.GetExecutionStatus;
  readonly description = "查询或等待指定任务状态，或以logs详情分页读取已刷盘任务记录。";
  private readonly details;
  constructor(connect: Connect) {
    super(ExecutionStatusSchema, connect);
    this.details = Object.freeze({ [McpDetail.Status]: new StatusDetailHandler(connect), [McpDetail.Logs]: new LogsDetailHandler(connect) });
  }
  override execute(input: Static<typeof ExecutionStatusSchema>, signal: AbortSignal): Promise<CallToolResult> {
    return input.detail === McpDetail.Logs ? this.details[input.detail].execute(input)
      : this.details[input.detail ?? McpDetail.Status].execute(input, signal);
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
  readonly description = "分页读取当前有效布局或指定任务的固定布局。";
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

type LabDataInput = Static<typeof QueryLabDataSchema>;
type SectionInputs = { [S in McpLabDataSection]: Extract<LabDataInput, { section: S }> };
type SectionInput<S extends McpLabDataSection> = { [K in S]: SectionInputs[K] & { section: K } }[S];
abstract class LabDataQueryHandler<S extends McpLabDataSection> {
  abstract execute(client: McpConnection["client"], input: SectionInputs[S]): Promise<CallToolResult>;
}
class VisionCapabilitiesHandler extends LabDataQueryHandler<McpLabDataSection.VisionCapabilities> {
  override async execute(client: McpConnection["client"]) {
    return response(await client.request({ method: HttpMethod.Get, path: "/vision/capabilities", response_schema: VisionCapabilitiesResponseSchema, timeout_ms: 10000 }));
  }
}
class VisionProjectQueryHandler extends LabDataQueryHandler<McpLabDataSection.VisionProjects> {
  override async execute(client: McpConnection["client"], input: Extract<LabDataInput, { section: McpLabDataSection.VisionProjects }>): Promise<CallToolResult> {
    if (!("vision_project_id" in input)) return response(await client.request({ method: HttpMethod.Get, path: visionListPath("/vision/projects", input),
      response_schema: VisionProjectListResponseSchema, timeout_ms: 10000 }));
    const path = `/vision/projects/${input.vision_project_id.toLowerCase()}/versions/${input.vision_project_version}`;
    return response(await client.request({ method: HttpMethod.Get, path, response_schema: VisionProjectResponseSchema, timeout_ms: 10000 }));
  }
}
class VisionModelQueryHandler extends LabDataQueryHandler<McpLabDataSection.VisionModels> {
  override async execute(client: McpConnection["client"], input: Extract<LabDataInput, { section: McpLabDataSection.VisionModels }>): Promise<CallToolResult> {
    if ("model_id" in input) return response(await client.request({ method: HttpMethod.Get, path: `/vision/models/${input.model_id.toLowerCase()}`,
      response_schema: VisionModelResponseSchema, timeout_ms: 10000 }));
    return response(await client.request({ method: HttpMethod.Get, path: visionListPath("/vision/models", input),
      response_schema: VisionModelListResponseSchema, timeout_ms: 10000 }));
  }
}
type CatalogSection = McpLabDataSection.Drugs | McpLabDataSection.Batches | McpLabDataSection.Sources | McpLabDataSection.Inventory;
class CatalogQueryHandler extends LabDataQueryHandler<CatalogSection> {
  override async execute(client: McpConnection["client"], input: SectionInputs[CatalogSection]): Promise<CallToolResult> {
    return response(await client.request({ method: HttpMethod.Get, path: catalogQueryPath(input.section, input),
      response_schema: CatalogResponseSchema, timeout_ms: 10000 }));
  }
}
class LabLayoutQueryHandler extends LabDataQueryHandler<McpLabDataSection.Layout> {
  override async execute(client: McpConnection["client"], input: SectionInputs[McpLabDataSection.Layout]): Promise<CallToolResult> {
    return response(await client.request({ method: HttpMethod.Get, path: catalogQueryPath(input.section, input),
      response_schema: LayoutResponseSchema, timeout_ms: 10000 }));
  }
}
class FieldSchemaQueryHandler extends LabDataQueryHandler<McpLabDataSection.Schemas> {
  override async execute(client: McpConnection["client"], input: SectionInputs[McpLabDataSection.Schemas]): Promise<CallToolResult> {
    return response(await client.request({ method: HttpMethod.Get, path: "/lab-data/schema?" + new URLSearchParams({ name: input.name }),
      response_schema: LabDataSchemaResponseSchema, timeout_ms: 10000 }));
  }
}
abstract class McpModeHandler<T> {
  constructor(protected readonly connect: Connect) {}
  abstract execute(input: T, signal: AbortSignal): Promise<CallToolResult>;
}
type EditInput = Static<typeof EditLabDataSchema>;
type CommitEdit = Extract<EditInput, { mode: McpLabEditMode.Commit }>;
class LabEditPreviewHandler extends McpModeHandler<Exclude<EditInput, CommitEdit>> {
  override async execute({ changes, reason, authorization_source }: Exclude<EditInput, CommitEdit>): Promise<CallToolResult> {
    const { client } = await this.connect();
    return response(await client.request({ method: HttpMethod.Post, path: "/lab-data/changes/preview", body: { changes, reason, authorization_source },
      response_schema: LabChangesPreviewResponseSchema, timeout_ms: 10000 }));
  }
}
class LabEditCommitHandler extends McpModeHandler<CommitEdit> {
  override execute({ changes, reason, authorization_source, ...input }: CommitEdit, signal: AbortSignal): Promise<CallToolResult> {
    return confirmedPost(this.connect, "/lab-data/changes", { changes, reason, authorization_source }, input, signal);
  }
}
class ImportLabDataTool extends ToolHandler<typeof LabImportFileSchema> {
  readonly name = McpToolName.ImportLabData;
  readonly description = "从本地 JSON 或 XLSX 文件预览现场数据修改，明确授权后向指定服务实例提交。";
  constructor(connect: Connect) { super(LabImportFileSchema, connect); }
  override async execute(input: Static<typeof LabImportFileSchema>, signal: AbortSignal) {
    const result = await importLabFile(await this.connect(), input, signal);
    return text(result.value, !result.ok);
  }
}
class ExportLabDataTool extends ToolHandler<typeof ExportLabDataSchema> {
  readonly name = McpToolName.ExportLabData;
  readonly description = "将指定分区的现场数据导出为 JSON 或 XLSX 文件，返回保存路径及基线回执。";
  constructor(connect: Connect) { super(ExportLabDataSchema, connect); }
  override async execute({ format, scope, service_instance_id, output_path, request_id = randomUUID() }: Static<typeof ExportLabDataSchema>, signal: AbortSignal) {
    try {
      const connection = await this.connect();
      if (service_instance_id.toLowerCase() !== connection.service_instance_id.toLowerCase()) throw new McpAdapterError(McpAdapterCode.InstanceMismatch);
      const result = await exportLabData(connection.client, { format, scope }, output_path, request_id.toLowerCase(), signal);
      return text({ ...result, request_id }, !("output_path" in result));
    } catch (error) { return failure(error, request_id); }
  }
}
class EditLabDataTool extends ToolHandler<typeof EditLabDataSchema> {
  readonly name = McpToolName.EditLabData;
  readonly description = "预览药品、批次、来源、布局及现场库存盘点、补充和换批，明确授权后可提交整组修改。";
  private readonly modes;
  constructor(connect: Connect) {
    super(EditLabDataSchema, connect);
    this.modes = Object.freeze({ [McpLabEditMode.Preview]: new LabEditPreviewHandler(connect), [McpLabEditMode.Commit]: new LabEditCommitHandler(connect) });
  }
  override execute(input: EditInput, signal: AbortSignal): Promise<CallToolResult> {
    return input.mode === McpLabEditMode.Commit ? this.modes[input.mode].execute(input, signal) : this.modes[input.mode ?? McpLabEditMode.Preview].execute(input);
  }
}
class QueryLabDataTool extends ToolHandler<typeof QueryLabDataSchema> {
  readonly name = McpToolName.QueryLabData;
  readonly description = "查询药品、批次、来源、现场库存与布局、字段契约、视觉项目固定版本及模型标签。";
  private readonly catalog = new CatalogQueryHandler();
  private readonly sections: { readonly [S in McpLabDataSection]: LabDataQueryHandler<S> } = {
    [McpLabDataSection.VisionCapabilities]: new VisionCapabilitiesHandler(),
    [McpLabDataSection.VisionProjects]: new VisionProjectQueryHandler(), [McpLabDataSection.VisionModels]: new VisionModelQueryHandler(),
    [McpLabDataSection.Layout]: new LabLayoutQueryHandler(),
    [McpLabDataSection.Inventory]: this.catalog, [McpLabDataSection.Drugs]: this.catalog, [McpLabDataSection.Batches]: this.catalog, [McpLabDataSection.Sources]: this.catalog,
    [McpLabDataSection.Schemas]: new FieldSchemaQueryHandler(),
  };
  constructor(connect: Connect) { super(QueryLabDataSchema, connect); }
  override async execute<S extends McpLabDataSection>(input: SectionInput<S>): Promise<CallToolResult> {
    const { client } = await this.connect();
    const section: S = input.section;
    return this.sections[section].execute(client, input);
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
  const request_id = (input.request_id ?? randomUUID()).toLowerCase();
  try {
    const { client, service_instance_id } = await connect();
    if (input.service_instance_id.toLowerCase() !== service_instance_id.toLowerCase()) throw new McpAdapterError(McpAdapterCode.InstanceMismatch);
    if (signal.aborted) throw new McpAdapterError(McpAdapterCode.Cancelled);
    return response({ ...await client.request({ method: HttpMethod.Post, path, request_id, body, response_schema: ApiWriteResponseSchema, timeout_ms: 10000 }), request_id });
  } catch (error) { return failure(error, request_id); }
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
  const code = error instanceof McpAdapterError || error instanceof LocalServiceClientError ? error.code : McpAdapterCode.ClientError;
  return text({ error: { code }, request_id }, true);
}
export function createMcpServer(runtime: string): Server {
  let pending: Promise<McpConnection> | undefined;
  const connect: Connect = () => pending ??= createLocalServiceClient(runtime, ClientPurpose.Mcp).catch(error => { pending = undefined; throw error; });
  const handlers = Object.freeze({
    [McpToolName.ExecuteMoves]: new ExecuteMovesTool(connect),
    [McpToolName.GetExecutionStatus]: new ExecutionStatusTool(connect),
    [McpToolName.GetRequestStatus]: new RequestStatusTool(connect),
    [McpToolName.GetLabDiagnostics]: new DiagnosticsTool(connect),
    [McpToolName.PauseExecution]: new WaitControlTool(connect, McpToolName.PauseExecution, TaskCommitOperation.Pause, "请求暂停任务，在当前动作允许的边界生效。"),
    [McpToolName.ResumeExecution]: new ResumeExecutionTool(connect),
    [McpToolName.CancelExecution]: new WaitControlTool(connect, McpToolName.CancelExecution, TaskCommitOperation.Cancel, "请求取消任务，在当前动作允许的边界结束执行。"),
    [McpToolName.ReviseTitrationBudget]: new ReviseTitrationBudgetTool(connect),
    [McpToolName.QueryLabLayout]: new LayoutTool(connect),
    [McpToolName.ImportLabData]: new ImportLabDataTool(connect),
    [McpToolName.ExportLabData]: new ExportLabDataTool(connect),
    [McpToolName.EditLabData]: new EditLabDataTool(connect),
    [McpToolName.QueryLabData]: new QueryLabDataTool(connect),
    [McpToolName.SaveVisionProject]: new SaveVisionProjectTool(connect),
    [McpToolName.GetDeviceReconciliation]: new ReconciliationTool(connect),
    [McpToolName.SubmitDeviceReconciliation]: new SubmitReconciliationTool(connect),
  } satisfies Record<McpToolName, ToolHandler<TSchema & Pick<TObject, "type">>>);
  const closed = new AbortController();
  const server = new Server({ name: "agent-titration", version: "0.1.0-dev.0" }, { capabilities: { tools: {} } });
  server.onclose = () => { closed.abort(); };
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: Object.values(handlers).map(handler => ({
    name: handler.name, description: handler.description, inputSchema: handler.schema,
  })) }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const name = request.params.name;
    if (!Object.hasOwn(handlers, name)) return text({ error: { code: McpAdapterCode.UnknownTool } }, true);
    const handler = handlers[name as keyof typeof handlers];
    try { return await handler.call(request.params.arguments ?? {}, AbortSignal.any([extra.signal, closed.signal])); }
    catch (error) { return failure(error); }
  });
  return server;
}
