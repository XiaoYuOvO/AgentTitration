import { Type } from "@sinclair/typebox";
import { ClientPurpose, Purpose, Uuid } from "../../../contracts/src/common.js";
import { PlanSchema } from "../../../contracts/src/plan.js";
import { TaskLogsGetInputSchema } from "../../../contracts/src/task-log.js";
import { TaskControlHttpSchema, TaskControlInputSchema } from "../../../contracts/src/task-control.js";
import { TitrationBudgetManagementInputSchema } from "../../../contracts/src/titration-management.js";
import { DropwiseResumeInputSchema, TitrationManagementResumeInputSchema } from "../../../contracts/src/titration-management.js";
import { VisionProjectInputSchema } from "../../../contracts/src/vision-project.js";
import { VisionProjectCreateInputSchema, VisionProjectVersionInputSchema } from "../../../contracts/src/vision-project-create.js";
import { ReconciliationGetInputSchema, ReconciliationListInputSchema } from "../../../contracts/src/reconciliation-query.js";
import { reconciliationSubmissionOptions, ReconciliationSubmitInputSchema } from "../../../contracts/src/reconciliation-submit.js";

export enum McpToolName {
  SaveExperimentPlan = "save_experiment_plan", QueryExperimentPlans = "query_experiment_plans",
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
  ViewCamera = "view_camera",
  CalibrateStandardCurve = "calibrate_standard_curve",
  AnalyzeStandardCurve = "analyze_standard_curve",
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
export { LabQuerySection as McpLabDataSection, EditLabDataSchema, ExportLabDataSchema, QueryLabDataSchema } from "../lab-data/inputs.js";
export { LabEditMode as McpLabEditMode } from "../../../contracts/src/lab-data-import.js";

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
export enum McpReturnReason {
  Preview = "preview", Accepted = "accepted", Status = "status", Paused = "paused", Terminal = "terminal",
  Blocked = "blocked", WaitTimeout = "wait_timeout", ConnectionLost = "connection_lost",
}
export { DshClientCode as McpAdapterCode, DshClientError as McpAdapterError } from "../service-client-error.js";
export enum McpDetail { Status = "status", Logs = "logs", VisionResults = "vision_results", Artifacts = "artifacts" }
export enum McpDiagnosticSection {
  Calibration = "calibration", Config = "config", Service = "service", Devices = "devices", Records = "records", Metrics = "metrics" }
function describedUuid(description: string): typeof Uuid { return { ...Uuid, description }; }
const requestPurpose: typeof Purpose = { ...Purpose, default: ClientPurpose.Mcp };
export const ExecuteMovesSchema = Type.Object({
  ...PlanSchema.properties,
  confirm: Type.Optional(Type.Boolean({ default: false, description: "true 时提交执行；默认只预览。" })),
  mock: Type.Optional(Type.Boolean({ default: true, description: "默认模拟。实机须使用对应服务、授权和明确的提交确认。" })),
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
export const VisionResultsDetailSchema = Type.Object({ ...TaskLogsGetInputSchema.properties, detail: Type.Literal(McpDetail.VisionResults) }, { additionalProperties: false });
export const ArtifactsDetailSchema = Type.Object({ ...TaskLogsGetInputSchema.properties, detail: Type.Literal(McpDetail.Artifacts) }, { additionalProperties: false });
export const ExecutionStatusSchema = Object.assign(Type.Union([StatusDetailSchema, LogsDetailSchema, VisionResultsDetailSchema, ArtifactsDetailSchema], {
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
const deviceEvidence = Type.Object({
  device_id: Uuid, device_state_version: Type.Integer({ minimum: 1 }), path: Type.String({ minLength: 1, maxLength: 160,
    description: "摘要内事实的点路径，如 liquid_path.syringe_contents、resources.SYRINGE.stopped 或 unresolved_effects。" }),
  offset: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
}, { additionalProperties: false });
export const DiagnosticsSchema = Type.Object({ section: Type.Optional(Type.Enum(McpDiagnosticSection, { default: McpDiagnosticSection.Service })),
  evidence: Type.Optional(deviceEvidence) }, { additionalProperties: false,
  if: { properties: { evidence: {} }, required: ["evidence"] }, then: { required: ["section"], properties: { section: { const: McpDiagnosticSection.Devices } } } });