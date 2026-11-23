import { Type } from "@sinclair/typebox";
import { LabEditMode as McpLabEditMode } from "../../../contracts/src/lab-data-import.js";
import { LabExportInputSchema } from "../../../contracts/src/lab-data-export.js";
import { LabChangesInputSchema } from "../../../contracts/src/lab-data-changes.js";
import { LabDataSchemaQuerySchema } from "../../../contracts/src/lab-data.js";
import { ClientPurpose, Purpose, Uuid } from "../../../contracts/src/common.js";
import { PageInputSchema } from "../../../contracts/src/layout-query.js";
import { PlanSchema } from "../../../contracts/src/plan.js";
import { TaskLogsGetInputSchema } from "../../../contracts/src/task-log.js";
import { TaskControlHttpSchema, TaskControlInputSchema } from "../../../contracts/src/task-control.js";
import { TitrationBudgetManagementInputSchema } from "../../../contracts/src/titration-management.js";
import { DropwiseResumeInputSchema, TitrationManagementResumeInputSchema } from "../../../contracts/src/titration-management.js";
import { VisionProjectGetInputSchema, VisionProjectInputSchema } from "../../../contracts/src/vision-project.js";
import { VisionProjectCreateInputSchema, VisionProjectVersionInputSchema } from "../../../contracts/src/vision-project-create.js";
import { VisionModelGetInputSchema, VisionModelListInputSchema } from "../../../contracts/src/vision-model-query.js";
import { ReconciliationGetInputSchema, ReconciliationListInputSchema } from "../../../contracts/src/reconciliation-query.js";
import { reconciliationSubmissionOptions, ReconciliationSubmitInputSchema } from "../../../contracts/src/reconciliation-submit.js";

export enum McpToolName {
  ExecuteMoves = "execute_moves",
  GetExecutionStatus = "get_execution_status",
  GetRequestStatus = "get_request_status",
  GetLabDiagnostics = "get_lab_diagnostics",
  PauseExecution = "pause_execution",
  ResumeExecution = "resume_execution",
  CancelExecution = "cancel_execution",
  ReviseTitrationBudget = "revise_titration_budget",
  QueryLabLayout = "query_lab_layout",
  ImportLabData = "import_lab_data",
  ExportLabData = "export_lab_data",
  EditLabData = "edit_lab_data",
  QueryLabData = "query_lab_data",
  SaveVisionProject = "save_vision_project",
  GetDeviceReconciliation = "get_device_reconciliation",
  SubmitDeviceReconciliation = "submit_device_reconciliation",
}
export const SubmitDeviceReconciliationSchema = Type.Object({ ...ReconciliationSubmitInputSchema.properties,
  service_instance_id: Uuid, request_id: Type.Optional(Uuid),
}, reconciliationSubmissionOptions);
export const GetDeviceReconciliationSchema = Object.assign(Type.Union([ReconciliationGetInputSchema, ReconciliationListInputSchema], {
  additionalProperties: false, properties: { reconciliation_id: Type.Optional(ReconciliationGetInputSchema.properties.reconciliation_id),
    ...ReconciliationListInputSchema.properties },
}), { type: ReconciliationGetInputSchema.type });
export enum McpLabDataSection {
  VisionCapabilities = "vision_capabilities", VisionProjects = "vision_projects", VisionModels = "vision_models", Schemas = "schemas", Drugs = "drugs", Batches = "batches", Sources = "sources", Inventory = "inventory", Layout = "layout",
}
export { McpLabEditMode };
const editPreview = Type.Object({ mode: Type.Optional(Type.Literal(McpLabEditMode.Preview)),
  ...LabChangesInputSchema.properties }, { additionalProperties: false });
const editCommit = Type.Object({ mode: Type.Literal(McpLabEditMode.Commit), service_instance_id: Uuid, request_id: Type.Optional(Uuid),
  ...LabChangesInputSchema.properties }, { additionalProperties: false });
export const ExportLabDataSchema = Type.Object({ ...LabExportInputSchema.properties, output_path: Type.String({ minLength: 1 }),
  service_instance_id: Uuid, request_id: Type.Optional(Uuid) }, { additionalProperties: false });
export const EditLabDataSchema = Object.assign(Type.Union([editPreview, editCommit], { additionalProperties: false,
  properties: { ...LabChangesInputSchema.properties, mode: Type.Optional(Type.Enum(McpLabEditMode)),
    service_instance_id: Type.Optional(Uuid), request_id: Type.Optional(Uuid) } }), { type: editPreview.type });

export enum McpVisionProjectMode { Preview = "preview", Create = "create", NewVersion = "new_version" }
export const PreviewVisionProjectSchema = Type.Object({
  mode: Type.Optional(Type.Literal(McpVisionProjectMode.Preview, { default: McpVisionProjectMode.Preview })),
  project: VisionProjectInputSchema,
}, { additionalProperties: false });
export const CreateVisionProjectSchema = Type.Object({
  mode: Type.Literal(McpVisionProjectMode.Create), ...VisionProjectCreateInputSchema.properties,
  service_instance_id: Uuid, request_id: Type.Optional(Uuid),
}, { additionalProperties: false });
export const NewVisionProjectVersionSchema = Type.Object({ ...CreateVisionProjectSchema.properties, ...VisionProjectVersionInputSchema.properties,
  mode: Type.Literal(McpVisionProjectMode.NewVersion) }, { additionalProperties: false });
const createProject = CreateVisionProjectSchema.properties;
export const SaveVisionProjectSchema = Object.assign(Type.Union([PreviewVisionProjectSchema, CreateVisionProjectSchema, NewVisionProjectVersionSchema], {
  additionalProperties: false, properties: { ...createProject, mode: Type.Optional(Type.Enum(McpVisionProjectMode, { default: McpVisionProjectMode.Preview })),
    vision_project_id: Type.Optional(Uuid), expected_project_version: Type.Optional(VisionProjectVersionInputSchema.properties.expected_project_version),
    reason: Type.Optional(createProject.reason), authorization_source: Type.Optional(createProject.authorization_source),
    service_instance_id: Type.Optional(Uuid) },
}), { type: PreviewVisionProjectSchema.type });
const capabilitiesQuery = Type.Object({ section: Type.Literal(McpLabDataSection.VisionCapabilities) }, { additionalProperties: false });
const fieldQuery = Type.Object({ section: Type.Literal(McpLabDataSection.Schemas), ...LabDataSchemaQuerySchema.properties }, { additionalProperties: false });
const projectQuery = Type.Object({ section: Type.Literal(McpLabDataSection.VisionProjects),
  ...VisionProjectGetInputSchema.properties }, { additionalProperties: false });
const projectList = Type.Object({ section: Type.Literal(McpLabDataSection.VisionProjects), ...PageInputSchema.properties }, { additionalProperties: false });
const modelGet = Type.Object({ section: Type.Literal(McpLabDataSection.VisionModels),
  ...VisionModelGetInputSchema.properties }, { additionalProperties: false });
const modelList = Type.Object({ section: Type.Literal(McpLabDataSection.VisionModels),
  ...VisionModelListInputSchema.properties }, { additionalProperties: false });
function catalogQueries<S extends McpLabDataSection>(section: S) {
  return [Type.Object({ section: Type.Literal(section), id: Uuid }, { additionalProperties: false }),
    Type.Object({ section: Type.Literal(section), ...PageInputSchema.properties }, { additionalProperties: false })] as const;
}
export const QueryLabDataSchema = Object.assign(Type.Union([projectQuery, projectList, capabilitiesQuery, modelGet, modelList, fieldQuery,
  ...catalogQueries(McpLabDataSection.Drugs), ...catalogQueries(McpLabDataSection.Batches), ...catalogQueries(McpLabDataSection.Sources),
  ...catalogQueries(McpLabDataSection.Inventory), Type.Object({ section: Type.Literal(McpLabDataSection.Layout),
    ...PageInputSchema.properties }, { additionalProperties: false })], {
  additionalProperties: false, properties: { section: Type.Enum(McpLabDataSection), name: Type.Optional(fieldQuery.properties.name),
    id: Type.Optional(Uuid),
    vision_project_id: Type.Optional(VisionProjectGetInputSchema.properties.vision_project_id),
    vision_project_version: Type.Optional(VisionProjectGetInputSchema.properties.vision_project_version),
    model_id: Type.Optional(VisionModelGetInputSchema.properties.model_id), ...VisionModelListInputSchema.properties },
}), { type: projectQuery.type });
export enum McpReturnReason {
  Preview = "preview", Accepted = "accepted", Status = "status", Paused = "paused", Terminal = "terminal",
  Blocked = "blocked", WaitTimeout = "wait_timeout", ConnectionLost = "connection_lost",
}
export enum McpAdapterCode {
  InvalidArguments = "INVALID_ARGUMENTS", InstanceMismatch = "INSTANCE_MISMATCH", ClientError = "CLIENT_ERROR",
  UnknownTool = "UNKNOWN_TOOL", Cancelled = "CANCELLED",
}
export class McpAdapterError extends Error {
  constructor(readonly code: McpAdapterCode) { super(code); }
}
export enum McpDetail { Status = "status", Logs = "logs" }
export enum McpDiagnosticSection { Config = "config", Service = "service", Devices = "devices", Records = "records", Metrics = "metrics" }
function describedUuid(description: string): typeof Uuid { return { ...Uuid, description }; }
const requestPurpose: typeof Purpose = { ...Purpose, default: ClientPurpose.Mcp };
export const ExecuteMovesSchema = Type.Object({
  ...PlanSchema.properties,
  confirm: Type.Optional(Type.Boolean({ default: false, description: "true 时提交执行；默认只预览。" })),
  mock: Type.Optional(Type.Boolean({ default: true, description: "当前仅支持模拟执行。" })),
  async_exec: Type.Optional(Type.Boolean({ default: false, description: "true 时受理后立即返回。" })),
  wait_timeout_ms: Type.Optional(Type.Integer({ minimum: 0, maximum: 120000, default: 30000 })),
  service_instance_id: Type.Optional(describedUuid("确认执行时必填，从服务诊断取得。")),
  request_id: Type.Optional(describedUuid("省略时生成，响应丢失后用原标识查询。")),
}, { additionalProperties: false, if: { properties: { confirm: { const: true } }, required: ["confirm"] },
  then: { properties: { service_instance_id: Uuid }, required: ["service_instance_id"] } });
export const StatusDetailSchema = Type.Object({ task_id: Uuid,
  wait_timeout_ms: Type.Optional(Type.Integer({ minimum: 0, maximum: 120000, default: 0 })),
  detail: Type.Optional(Type.Literal(McpDetail.Status, { default: McpDetail.Status })),
}, { additionalProperties: false });
export const LogsDetailSchema = Type.Object({ ...TaskLogsGetInputSchema.properties, detail: Type.Literal(McpDetail.Logs) }, { additionalProperties: false });
export const ExecutionStatusSchema = Object.assign(Type.Union([StatusDetailSchema, LogsDetailSchema], {
  additionalProperties: false, properties: { ...StatusDetailSchema.properties, ...LogsDetailSchema.properties,
    detail: Type.Optional(Type.Enum(McpDetail, { default: McpDetail.Status })) },
}), { type: StatusDetailSchema.type });
export const RequestStatusSchema = Type.Object({ request_id: Uuid,
  purpose: Type.Optional(requestPurpose),
}, { additionalProperties: false });
export const WaitControlSchema = Type.Object({ ...TaskControlInputSchema.properties,
  service_instance_id: TaskControlHttpSchema.properties.service_instance_id, request_id: Type.Optional(Uuid),
}, { additionalProperties: false });
const resumeProperties = { ...WaitControlSchema.properties, ...TitrationManagementResumeInputSchema.properties,
  residue_disposition: Type.Optional(Type.Union([TitrationManagementResumeInputSchema.properties.residue_disposition, DropwiseResumeInputSchema.properties.residue_disposition])) };
const titrationResume = Type.Object(resumeProperties, { additionalProperties: false });
export const ResumeControlSchema = Object.assign(Type.Union([WaitControlSchema, titrationResume], {
  additionalProperties: false, properties: { ...resumeProperties, expected_plan_revision: Type.Optional(resumeProperties.expected_plan_revision),
    pause_id: Type.Optional(resumeProperties.pause_id) },
}), { type: WaitControlSchema.type });
export const ReviseTitrationBudgetSchema = Type.Object({ ...TitrationBudgetManagementInputSchema.properties,
  service_instance_id: Uuid, request_id: Type.Optional(Uuid) }, { additionalProperties: false });
export const DiagnosticsSchema = Type.Object({ section: Type.Optional(Type.Enum(McpDiagnosticSection, { default: McpDiagnosticSection.Service })) },
  { additionalProperties: false });
