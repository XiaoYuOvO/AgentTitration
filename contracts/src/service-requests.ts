import { TerminalTaskStatusSchema } from "./task-state.js";
import { TaskDriverFailureSchema } from "./runtime-failures.js";
export enum ServiceOperation {
  TaskSubmit = "task.submit",
  PlanPreflight = "plan.preflight",
  PlanPreview = "plan.preview",
  TaskGet = "task.get",
  VisionArtifactsGet = "task.vision_artifacts.get",
  VisionResultsGet = "task.vision_results.get",
  TaskLogsGet = "task.logs.get",
  RequestGet = "request.get",
  DevicesGet = "devices.get",
  CatalogGet = "catalog.get",
  LabImportPreview = "lab_data.imports.preview",
  LabChangesPreview = "lab_data.changes.preview",
  LabLayoutGet = "lab_layout.get",
  LayoutGet = "layout.get",
  VisionProjectsList = "vision_projects.list",
  VisionProjectGet = "vision_project.get",
  VisionProjectPreview = "vision_project.preview",
  VisionModelsList = "vision_models.list",
  VisionModelGet = "vision_model.get",
  ReconciliationsList = "reconciliations.list",
  ReconciliationGet = "reconciliation.get",
}
export enum ServiceCapability {
  ServiceRead = "service_read", VisionContextRead = "vision_context_read", TaskRead = "task_read", TaskManage = "task_manage",
  DataEdit = "data_edit", ConfigRead = "config_read", ConfigManage = "config_manage", CredentialsManage = "credentials_manage",
  ServiceShutdown = "service_shutdown", ReconciliationSubmit = "reconciliation_submit", VisionBusiness = "vision_business", NativeCommand = "native_command",
}
import { TaskAllowedOperation, TaskStatus } from "./task-state.js";
import { RequestStatus, StartupStatus } from "./runtime.js";
import { DeviceMode } from "./simulation.js";
export enum StorageStatus {
  Verified = "verified",
  ReadOnly = "read_only",
}
export enum QueryStatus {
  Ok = "ok",
  Rejected = "rejected",
}
import { RuntimeStartupBlockReason } from "./runtime-service.js";
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger, Purpose, SchemaVersion, Timestamp, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { ActionType, PlanSchema } from "./plan.js";
import type { PlanPreflightInput, PlanPreflightView } from "./plan-preflight.js";
import { PlanAnalysisSchema } from "./plan-analysis.js";
import { ApiErrorSchema, JsonValueSchema, RuntimeIdentitySchema } from "./runtime.js";
import type { ApiError, RequestRecord } from "./runtime.js";
import { SimulationTaskSchema } from "./simulation-task.js";
import { SimulationDeviceSchema } from "./simulation-device.js";
import type { VisionArtifactPage } from "./vision-artifact.js";
import type { VisionResultsPage } from "./vision-result.js";
import type { TaskLogsGetInput, TaskLogsPage } from "./task-log.js";
import type { LabImportInput, LabImportPreview } from "./lab-data-import.js";
import type { LabChangesInput, LabChangesPreview } from "./lab-data-changes.js";
import type { CatalogPage, CatalogQuery } from "./lab-catalog-query.js";
import type { LayoutGetInput, LayoutPage, PageInputSchema } from "./layout-query.js";
import type { VisionProjectListInput, VisionProjectPage } from "./vision-project-query.js";
import type { VisionModelSnapshot, VisionProjectGetInput, VisionProjectInput, VisionProjectPreview, VisionProjectSnapshot } from "./vision-project.js";
import type { VisionModelGetInput, VisionModelListInput, VisionModelPage } from "./vision-model-query.js";
import type { ReconciliationCase, ReconciliationGetInput, ReconciliationListInput, ReconciliationPage } from "./reconciliation-query.js";

export const TaskSubmitInputSchema = Type.Object({ ...PlanSchema.properties,
  revision: Type.Optional(PositiveInteger), mock: Type.Optional(Type.Boolean()), confirm: Type.Literal(true) }, { additionalProperties: false });
export const PlanPreviewInputSchema = PlanSchema;
export const TaskGetInputSchema = Type.Object({ task_id: Uuid }, { additionalProperties: false });
export const RequestGetInputSchema = Type.Object({ purpose: Purpose, request_id: Uuid }, { additionalProperties: false });
export const DeviceListInputSchema = Type.Object({}, { additionalProperties: false });
export const DeviceListViewSchema = Type.Object({ devices: Type.Array(Type.Object({
  state: SimulationDeviceSchema, locked: Type.Boolean(),
}, { additionalProperties: false }), { maxItems: 1 }) }, { additionalProperties: false });
export type DeviceListView = DeepReadonly<Static<typeof DeviceListViewSchema>>;
export const TaskAcceptedViewSchema = Type.Object({ task_id: Uuid, mock: Type.Boolean(), status: Type.Literal(TaskStatus.Accepted),
  task_version: Type.Literal(1), plan_revision: Type.Literal(1), progress_seq: Type.Literal(0), created_at: Timestamp },
{ additionalProperties: false });
export const TaskViewSchema = Type.Object({
  ...Type.Pick(SimulationTaskSchema, ["schema_version", "task_id", "mock", "status", "task_version", "plan_revision", "progress_seq",
    "action_index", "progress", "pause", "budgets", "inflight_unit", "created_at", "updated_at", "started_at", "finished_at"]).properties,
  allowed_operations: Type.Array(Type.Enum(TaskAllowedOperation), { uniqueItems: true }), execution_blocked: Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]),
  execution_failure: Type.Optional(TaskDriverFailureSchema),
}, { additionalProperties: false });
export const PrunedTaskViewSchema = Type.Object({ task_id: Uuid, status: TerminalTaskStatusSchema, finished_at: Timestamp,
  pruned: Type.Literal(true) }, { additionalProperties: false });
export type PrunedTaskView = DeepReadonly<Static<typeof PrunedTaskViewSchema>>;
export const TaskQueryViewSchema = Type.Union([TaskViewSchema, PrunedTaskViewSchema]);
export const RequestRecordSchema = Type.Object({ purpose: Purpose, request_id: Uuid, service_instance_id: Uuid,
  operation: Type.String({ minLength: 1, maxLength: 256 }), request_registered: Type.Literal(true),
  status: Type.Union(([RequestStatus.Accepted, RequestStatus.Running, RequestStatus.Succeeded, RequestStatus.Failed, RequestStatus.Unknown] as const).map((value) => Type.Literal(value))),
  task_id: Type.Union([Uuid, Type.Null()]), result: Type.Ref(JsonValueSchema), error: Type.Union([ApiErrorSchema, Type.Null()]),
}, { additionalProperties: false });
const serviceFields = { schema_version: SchemaVersion, runtime_identity: RuntimeIdentitySchema,
  startup_status: Type.Enum(StartupStatus), startup_blocked: Type.Optional(Type.Enum(RuntimeStartupBlockReason)),
  storage_status: Type.Union([Type.Literal(StorageStatus.Verified), Type.Literal(StorageStatus.ReadOnly)]), storage_epoch: PositiveInteger,
  hardware_verified: Type.Literal(false),
  capabilities: Type.Object({ plan_preview: Type.Boolean(), task_submit: Type.Boolean(), task_read: Type.Boolean(), request_read: Type.Boolean(),
    supported_actions: Type.Array(Type.Enum(ActionType), { uniqueItems: true }) }, { additionalProperties: false }),
};
export enum PicoDiagnosticVersion { AtDiag1 = "at-diag.1" }
export const PicoDiagnosticEvidenceSchema = Type.Object({ communication_generation: Uuid, firmware_version: Type.Literal(PicoDiagnosticVersion.AtDiag1),
  last_request_id: PositiveInteger, observed_at: Timestamp }, { additionalProperties: false });
export type PicoDiagnosticEvidence = Static<typeof PicoDiagnosticEvidenceSchema>;
export const ServiceSnapshotSchema = Type.Union([
  Type.Object({ ...serviceFields, device_ready: Type.Boolean(), device_mode: Type.Union([Type.Literal(DeviceMode.Simulated), Type.Literal(DeviceMode.PicoBench)]) }, { additionalProperties: false }),
  Type.Object({ ...serviceFields, hardware_verified: Type.Boolean(), device_ready: Type.Boolean(), device_mode: Type.Literal(DeviceMode.PicoField) }, { additionalProperties: false }),
  Type.Object({ ...serviceFields, device_ready: Type.Literal(false), device_mode: Type.Literal(DeviceMode.PicoDiagnostic),
    pico_diagnostic: Type.Union([PicoDiagnosticEvidenceSchema, Type.Null()]) }, { additionalProperties: false }),
]);
export const PlanPreviewViewSchema = PlanAnalysisSchema;
export type TaskSubmitInput = DeepReadonly<Static<typeof TaskSubmitInputSchema>>;
export type PlanPreviewInput = DeepReadonly<Static<typeof PlanPreviewInputSchema>>;
export type TaskGetInput = DeepReadonly<Static<typeof TaskGetInputSchema>>;
export type RequestGetInput = DeepReadonly<Static<typeof RequestGetInputSchema>>;
export type TaskAcceptedView = DeepReadonly<Static<typeof TaskAcceptedViewSchema>>;
export type TaskView = DeepReadonly<Static<typeof TaskViewSchema>>;
export type ServiceSnapshot = DeepReadonly<Static<typeof ServiceSnapshotSchema>>;
export type PlanPreviewView = DeepReadonly<Static<typeof PlanPreviewViewSchema>>;
export type QueryResult<T> = Readonly<{ status: QueryStatus.Ok; data: T }> | Readonly<{ status: QueryStatus.Rejected; error: ApiError }>;
export type OperationMap = {
  [ServiceOperation.TaskSubmit]: { input: TaskSubmitInput; output: TaskAcceptedView };
  [ServiceOperation.PlanPreflight]: { input: PlanPreflightInput; output: PlanPreflightView };
  [ServiceOperation.PlanPreview]: { input: PlanPreviewInput; output: PlanPreviewView };
  [ServiceOperation.TaskGet]: { input: TaskGetInput; output: TaskView | PrunedTaskView };
  [ServiceOperation.VisionArtifactsGet]: { input: TaskLogsGetInput; output: VisionArtifactPage };
  [ServiceOperation.VisionResultsGet]: { input: TaskLogsGetInput; output: VisionResultsPage };
  [ServiceOperation.TaskLogsGet]: { input: TaskLogsGetInput; output: TaskLogsPage };
  [ServiceOperation.RequestGet]: { input: RequestGetInput; output: RequestRecord };
  [ServiceOperation.DevicesGet]: { input: Static<typeof DeviceListInputSchema>; output: DeviceListView };
  [ServiceOperation.CatalogGet]: { input: CatalogQuery; output: CatalogPage };
  [ServiceOperation.LabImportPreview]: { input: LabImportInput; output: LabImportPreview };
  [ServiceOperation.LabChangesPreview]: { input: LabChangesInput; output: LabChangesPreview };
  [ServiceOperation.LabLayoutGet]: { input: Static<typeof PageInputSchema>; output: LayoutPage };
  [ServiceOperation.LayoutGet]: { input: LayoutGetInput; output: LayoutPage };
  [ServiceOperation.VisionProjectsList]: { input: VisionProjectListInput; output: VisionProjectPage };
  [ServiceOperation.VisionProjectGet]: { input: VisionProjectGetInput; output: VisionProjectSnapshot };
  [ServiceOperation.VisionProjectPreview]: { input: VisionProjectInput; output: VisionProjectPreview };
  [ServiceOperation.VisionModelsList]: { input: VisionModelListInput; output: VisionModelPage };
  [ServiceOperation.VisionModelGet]: { input: VisionModelGetInput; output: VisionModelSnapshot };
  [ServiceOperation.ReconciliationsList]: { input: ReconciliationListInput; output: ReconciliationPage };
  [ServiceOperation.ReconciliationGet]: { input: ReconciliationGetInput; output: ReconciliationCase };
};
export type SubmitOperation = ServiceOperation.TaskSubmit;
export type QueryOperation = Exclude<ServiceOperation, SubmitOperation>;
export type OperationInput<K extends keyof OperationMap> = OperationMap[K]["input"];
export type OperationOutput<K extends keyof OperationMap> = OperationMap[K]["output"];
