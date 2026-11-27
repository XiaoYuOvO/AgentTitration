import { DispositionHttpSchema } from "../../../contracts/src/calibration-disposition.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { AuthenticationStatus } from "./credentials.js";
import { QueryStatus, ServiceOperation } from "../../../contracts/src/service-requests.js";
import { AdmissionStatus } from "../ports/admission.js";
import { Readable } from "node:stream";
import Fastify from "fastify";
import { HttpWorkbookImport } from "./http-workbook-import.js";
import websocket from "@fastify/websocket";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "@sinclair/typebox";
import type { Static, TObject, TSchema } from "@sinclair/typebox";
import { TaskLogsGetInputSchema } from "../../../contracts/src/task-log.js";
import { DiagnosticTimelineQuerySchema, DiagnosticTimelineResponseSchema } from "../../../contracts/src/diagnostic-timeline.js";
import { IncidentKind, ManagementDiagnosticsResponseSchema } from "../../../contracts/src/management-incidents.js";
import type { ManagementDiagnosticsPort } from "../ports/management-diagnostics.js";
import { LabFileFormat, LabExportHttpSchema, type LabExportHttp } from "../../../contracts/src/lab-data-export.js";
import { workbookMedia, LabImportHttpSchema, type LabImportInput, type LabImportHttp } from "../../../contracts/src/lab-data-import.js";
import { LabImportLimitsResponseSchema, LabImportPreviewResponseSchema, LabChangesPreviewResponseSchema } from "../../../contracts/src/service-http.js";
import { LabChangesHttpSchema, type LabChangesHttp } from "../../../contracts/src/lab-data-commit.js";
import type { LabChangesInput } from "../../../contracts/src/lab-data-changes.js";
import { catalogSections } from "../../../contracts/src/lab-catalog-query.js";
import { CatalogResponseSchema } from "../../../contracts/src/service-http.js";
import { LayoutGetInputSchema, PageCursorSchema } from "../../../contracts/src/layout-query.js";
import { ReconciliationGetInputSchema, ReconciliationListInputSchema } from "../../../contracts/src/reconciliation-query.js";
import type { ReconciliationGetInput, ReconciliationScope } from "../../../contracts/src/reconciliation-query.js";
import { ReconciliationSubmitHttpSchema } from "../../../contracts/src/reconciliation-submit.js";
import type { ReconciliationSubmitHttp } from "../../../contracts/src/reconciliation-submit.js";
import { ReconciliationListResponseSchema, ReconciliationResponseSchema } from "../../../contracts/src/service-http.js";
import type { ApiResponseSchema } from "../../../contracts/src/service-http.js";
import { VisionModelGetInputSchema } from "../../../contracts/src/vision-model-query.js";
import type { VisionProjectInput } from "../../../contracts/src/vision-project.js";
import { VisionProjectCreateHttpSchema, VisionProjectVersionHttpSchema } from "../../../contracts/src/vision-project-create.js";
import type { VisionProjectCreateHttp, VisionProjectVersionHttp } from "../../../contracts/src/vision-project-create.js";
import { ClientPurpose, PositiveDecimalInteger, Uuid } from "../../../contracts/src/common.js";
import { DeviceMode } from "../../../contracts/src/simulation.js";
import { JsonValueSchema } from "../../../contracts/src/runtime.js";
import type { ApiError, JsonValue, Principal, RuntimeDirectoryIdentity } from "../../../contracts/src/runtime.js";
import { PlanPreflightInputSchema, type PlanPreflightInput } from "../../../contracts/src/plan-preflight.js";
import { PlanPreflightResponseSchema } from "../../../contracts/src/service-http.js";
import { DeviceListInputSchema, PlanPreviewInputSchema, RequestGetInputSchema, TaskGetInputSchema } from "../../../contracts/src/service-requests.js";
import type { PlanPreviewInput, QueryResult, RequestGetInput, ServiceSnapshot, TaskGetInput, TaskSubmitInput } from "../../../contracts/src/service-requests.js";
import { visionCapabilities } from "../../../contracts/src/vision-project.js";
import { VisionCapabilitiesResponseSchema, VisionProjectListResponseSchema, DeviceListResponseSchema, LayoutResponseSchema, VisionModelListResponseSchema, VisionModelResponseSchema, VisionProjectResponseSchema, VisionProjectPreviewResponseSchema, PlanPreviewResponseSchema, RequestResponseSchema, ServiceResponseSchema, TaskResponseSchema,
  VisionArtifactListResponseSchema, VisionResultsResponseSchema, TaskLogsResponseSchema, TaskSubmitHttpSchema, ApiWriteResponseSchema } from "../../../contracts/src/service-http.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { ConfigReloadHttpSchema, type PublicServiceConfig } from "../../../contracts/src/service-config.js";
import { ConfigResponseSchema } from "../../../contracts/src/service-http.js";
import { DiagnosticView, StorageDiagnosticQuerySchema, type StorageDiagnostic, type StorageDiagnosticQuery } from "../../../contracts/src/storage-fault-diagnostics.js";
import { LabDataSchemaResponseSchema, StorageDiagnosticResponseSchema } from "../../../contracts/src/service-http.js";
import { labDataSchemas, LabDataSchemaQuerySchema } from "../../../contracts/src/lab-data.js";
import type { ServiceApplicationPort } from "../ports/requests.js";
import { Capability, type CredentialAuthority } from "./credentials.js";
import type { VisionSocket } from "./vision-socket.js";
import type { ServiceCameras } from "../application/service-cameras.js";
import type { ServiceStandardCurve } from "../application/service-standard-curve.js";
import { AnalysisRequestSchema, CalibrationRequestSchema } from "../../../contracts/src/standard-curve.js";
import { CalibrationReplyResponseSchema, AnalysisReplyResponseSchema, CameraDirectoryResponseSchema, CameraFrameResponseSchema } from "../../../contracts/src/service-http.js";
import { CameraIdSchema, CameraSettingsHttpSchema } from "../../../contracts/src/usb-camera.js";
import { FieldDispositionResponseSchema, CalibrationReadQuerySchema, CalibrationSettingsHttpSchema, CalibrationMoveHttpSchema, CalibrationPublishHttpSchema, CalibrationSaveHttpSchema, CalibrationReconnectHttpSchema, WorkbenchCalibrationResponseSchema } from "../../../contracts/src/workbench-calibration.js";
import { HoleCaptureHttpSchema, HolePlanCommitSchema, HolePlanInputSchema, HolePlanResponseSchema } from "../../../contracts/src/hole-registration.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { TaskControlHttpSchema } from "../../../contracts/src/task-control.js";
import type { TaskControlHttp } from "../../../contracts/src/task-control.js";
import { isDropwiseResume, TaskResumeHttpSchema, TitrationBudgetManagementHttpSchema } from "../../../contracts/src/titration-management.js";
import type { TaskResumeHttp, TitrationBudgetManagementHttp } from "../../../contracts/src/titration-management.js";
import type { AdmissionResult } from "../ports/admission.js";
import type { TaskControlView } from "../../../contracts/src/task-control.js";

const waitControls = [TaskCommitOperation.Pause, TaskCommitOperation.Cancel] as const;
const waitControlPath = (operation: typeof waitControls[number]) => `/v1/tasks/:task_id/${operation}`;
const resumePath = "/v1/tasks/:task_id/resume", budgetPath = "/v1/tasks/:task_id/budget-revisions";
const exportMedia = { [LabFileFormat.Json]: "application/json",
  [LabFileFormat.Xlsx]: workbookMedia } satisfies Record<LabFileFormat, string>;
const labExportsPath = "/v1/lab-data/exports";
const labImportsPath = "/v1/lab-data/imports";
const labChangesPath = "/v1/lab-data/changes";
const projectCreatePath = "/v1/vision/projects", projectVersionPath = projectCreatePath + "/:project_id/versions";
const reconciliationSubmitPath = "/v1/reconciliations/:reconciliation_id/observations";
const cameraSettingsPath = "/v1/cameras/:camera_id/settings";
const calibrationPath = "/v1/calibration";
import { ServiceShutdownHttpSchema, ServiceShutdownPath, type ServiceShutdownHttp } from "../../../contracts/src/service-shutdown.js";

import { CredentialTargetSchema, CredentialUpdateHttpSchema } from "../../../contracts/src/credential-update.js";
const credentialPath = "/v1/credentials/:purpose/:operation";
const shutdownPath = `/v1${ServiceShutdownPath}`;
const writePaths = new Set(["/v1/config/reload", cameraSettingsPath, credentialPath, labImportsPath, labExportsPath, labChangesPath, shutdownPath, "/v1/tasks", projectCreatePath, projectVersionPath, reconciliationSubmitPath, resumePath, budgetPath, ...waitControls.map(waitControlPath)]);

export type HttpServiceOptions = Readonly<{ application: ServiceApplicationPort; authority: CredentialAuthority;
  service_instance_id: string; runtime_identity: RuntimeDirectoryIdentity; snapshot: () => ServiceSnapshot;
  publicConfig?: () => PublicServiceConfig | null; import_bytes?: number; requestStop?: () => void; diagnostics?: (view: DiagnosticView) => StorageDiagnostic;
  incidents?: ManagementDiagnosticsPort;
  port?: number; vision?: VisionSocket; cameras?: ServiceCameras; standardCurve?: ServiceStandardCurve }>;
const validateUuid = createValidator(Uuid);
const logQuerySchema = Type.Object({ limit: Type.Optional(Type.String({ pattern: "^[1-9][0-9]*(?![\\s\\S])", maxLength: 16 })),
  cursor: TaskLogsGetInputSchema.properties.cursor }, { additionalProperties: false });
const pageQuerySchema = Type.Object({ limit: logQuerySchema.properties.limit, cursor: Type.Optional(PageCursorSchema) }, { additionalProperties: false });
const layoutQuerySchema = Type.Object({ ...logQuerySchema.properties, task_id: LayoutGetInputSchema.properties.task_id }, { additionalProperties: false });
const failure = (code: ApiErrorCode, message: string): ApiError => ({ code, message, details: null });
const statuses: Readonly<Record<string, number>> = {
  AUTH_REQUIRED: 401, AUTH_INVALID: 401, PERMISSION_DENIED: 403, NOT_FOUND: 404, TASK_NOT_FOUND: 404, REQUEST_NOT_FOUND: 404,
  INSTANCE_MISMATCH: 409, REQUEST_CONFLICT: 409, EXPERIMENT_BUSY: 409, PRECONDITION_FAILED: 409, TASK_STATE_CONFLICT: 409, TASK_VERSION_CONFLICT: 409,
  INVALID_REQUEST: 400, INVALID_JSON: 400, INVALID_PLAN: 422, VALIDATION_FAILED: 422, UNSUPPORTED_MODE: 422,
  UNSUPPORTED_ACTION: 422, RESOURCE_LIMIT: 429, STORAGE_UNAVAILABLE: 503, PERSISTENCE_UNAVAILABLE: 503,
  DEVICE_NOT_READY: 503, INVALID_CONFIGURATION: 503, REQUEST_TOO_LARGE: 413, INTERNAL_ERROR: 500,
};
const statusFor = (error: ApiError) => statuses[error.code] ?? 500;
type ResponseValue<T> = Static<typeof JsonValueSchema> extends T ? JsonValue
  : T extends object ? { readonly [K in keyof T]: ResponseValue<T[K]> } : T;
function object(input: unknown): input is Record<string, unknown> { return input !== null && typeof input === "object" && !Array.isArray(input); }

const importTooLarge = () => Object.assign(new Error("导入正文超过字节上限。"), { statusCode: 413 });
async function* boundedImport(stream: Readable, limit: number) {
  let received = 0;
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    received += Buffer.byteLength(chunk);
    if (received > limit) throw importTooLarge();
    yield chunk;
  }
}

export async function createHttpService(options: HttpServiceOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024, ajv: { customOptions: {
    strict: true, coerceTypes: false, useDefaults: false, removeAdditional: false,
  } } });
  const vision = options.vision;
  for (const operation of ["move", "save", "publish", "settings", "reconnect"]) writePaths.add(calibrationPath + "/" + operation);
  writePaths.add(calibrationPath + "/holes/capture");
  writePaths.add(calibrationPath + "/holes/commit");
  if (vision) await app.register(websocket, { options: { maxPayload: vision.limits.message_bytes, perMessageDeflate: false } });
  app.addSchema(JsonValueSchema);
  const principals = new WeakMap<FastifyRequest, Principal>();
  const knownRoutes = new Set<string>();
  app.addHook("onRoute", route => { knownRoutes.add(route.url); });
  const workbooks = new HttpWorkbookImport(options.service_instance_id, options.application, principal, sendError);
  const writeRequest = (request: FastifyRequest) => request.method === "POST" && writePaths.has(request.routeOptions.url ?? "");
  function requestId(request: FastifyRequest): string | null {
    const checked = validateUuid(workbooks.requestId(request) ?? (object(request.body) ? request.body["request_id"] : null));
    return checked.valid ? checked.value.toLowerCase() : null;
  }
  function send<S extends TObject>(_schema: S, reply: FastifyReply, status: number, body: ResponseValue<Static<NoInfer<S>>>): FastifyReply {
    return reply.code(status).send(body);
  }
  function sendError(request: FastifyRequest, reply: FastifyReply, error: ApiError): FastifyReply {
    const write = writeRequest(request);
    const template = request.routeOptions.url;
    options.incidents?.record({ kind: IncidentKind.Http, at: new Date().toISOString(), service_instance_id: options.service_instance_id,
      code: Object.values(ApiErrorCode).find(c => c === error.code) ?? ApiErrorCode.InternalError,
      status: statusFor(error), route: template && knownRoutes.has(template) ? template : null, request_id: requestId(request) });
    const body = { service_instance_id: options.service_instance_id, error: workbooks.locate(request, error) };
    return write ? send(ApiWriteResponseSchema, reply, statusFor(error), { ...body, request_id: requestId(request), request_registered: false })
      : send(ServiceResponseSchema, reply, statusFor(error), body);
  }
  function principal(request: FastifyRequest): Principal {
    const found = principals.get(request);
    if (!found) throw new Error("认证主体缺失。");
    return found;
  }
  const guard = (capability: Capability) => async (request: FastifyRequest, reply: FastifyReply) => {
    const invalid = options.authority.authorize(principal(request), capability);
    if (invalid) return sendError(request, reply, invalid);
  };
  function query<S extends TSchema>(request: FastifyRequest, reply: FastifyReply, _schema: ApiResponseSchema<S>,
    result: QueryResult<ResponseValue<Static<NoInfer<S>>>>): FastifyReply {
    return result.status === QueryStatus.Ok ? reply.code(200).send({ service_instance_id: options.service_instance_id, data: result.data })
      : sendError(request, reply, result.error);
  }
  app.addHook("onRequest", async (request, reply) => {
    const session = request.headers["x-at-session-id"];
    if (Array.isArray(session)) return sendError(request, reply, failure(ApiErrorCode.InvalidRequest, "会话标识无效。"));
    const authenticated = options.authority.authenticate(request.headers.authorization, session);
    if (authenticated.status === AuthenticationStatus.Rejected) return sendError(request, reply, authenticated.error);
    principals.set(request, authenticated.principal);
  });
  app.setErrorHandler((error, request, reply) => {
    let known = failure(ApiErrorCode.InternalError, "服务处理失败。");
    if (object(error)) {
      if (error["validation"]) known = failure(ApiErrorCode.InvalidRequest, "请求结构无效。");
      else if (error["code"] === "FST_ERR_CTP_INVALID_JSON_BODY") known = failure(ApiErrorCode.InvalidJson, "请求JSON无效。");
      else if (error["statusCode"] === 413) known = failure(ApiErrorCode.RequestTooLarge, "请求超过消息上限。");
    }
    return sendError(request, reply, known);
  });
  app.setNotFoundHandler((request, reply) => sendError(request, reply, failure(ApiErrorCode.NotFound, "接口不存在。")));
  app.get("/v1/service", { onRequest: guard(Capability.ServiceRead) }, async (request, reply) => {
    const current = options.snapshot(), actor = principal(request);
    const read = options.authority.authorize(actor, Capability.TaskRead) === null;
    const fieldSubmit = current.device_mode !== DeviceMode.PicoField || actor.purpose !== ClientPurpose.Mcp
      || options.publicConfig?.()?.access.mcp_field_submit_enabled === true;
    return send(ServiceResponseSchema, reply, 200, { service_instance_id: options.service_instance_id, data: {
      ...current, runtime_identity: options.runtime_identity, capabilities: { ...current.capabilities,
        plan_preview: current.capabilities.plan_preview && read, task_read: current.capabilities.task_read && read,
        task_submit: current.capabilities.task_submit && fieldSubmit && options.authority.authorize(actor, Capability.TaskManage) === null,
        request_read: current.capabilities.request_read,
      } } });
  });
  app.post<{ Body: Static<typeof ConfigReloadHttpSchema> }>("/v1/config/reload", { onRequest: guard(Capability.ConfigManage), schema: { body: ConfigReloadHttpSchema } }, async (request, reply) => {
    const { request_id, service_instance_id, expected_config_revision } = request.body;
    const result = await options.application.reloadConfig?.({ request_id, service_instance_id, principal: principal(request) }, expected_config_revision);
    if (!result) return sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "配置重载不可用。"));
    if (result.status === AdmissionStatus.Rejected) return sendError(request, reply, result.error);
    return send(ApiWriteResponseSchema, reply, 202, { service_instance_id: options.service_instance_id,
      request_id: request_id.toLowerCase(), request_registered: true, data: result.record });
  });
  app.get("/v1/config", { onRequest: guard(Capability.ConfigRead) }, async (request, reply) => {
    const data = options.publicConfig?.();
    return data ? send(ConfigResponseSchema, reply, 200, { service_instance_id: options.service_instance_id, data })
      : sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "本实例尚未装载有效配置。"));
  });
  app.get<{ Querystring: Static<typeof CalibrationReadQuerySchema> }>(calibrationPath, {
    onRequest: guard(Capability.ConfigManage), schema: { querystring: CalibrationReadQuerySchema },
  }, async (request, reply) => {
    const calibration = options.application.calibration, identity = principal(request);
    const result = request.query.read_board ? await calibration?.readBoard(identity) : calibration?.read(identity);
    return result ? query(request, reply, WorkbenchCalibrationResponseSchema, result)
      : sendError(request, reply, failure(ApiErrorCode.DeviceNotReady, "当前实例未配置校准服务。"));
  });
  app.get(calibrationPath + "/disposition", { onRequest: guard(Capability.TaskRead) }, (request, reply) => {
    const result = options.application.calibration?.readDisposition?.(principal(request));
    return result ? query(request, reply, FieldDispositionResponseSchema, result)
      : sendError(request, reply, failure(ApiErrorCode.DeviceNotReady, "当前实例未配置校准服务。"));
  });
  function calibrationReceipt(request: FastifyRequest, reply: FastifyReply, id: string, result: AdmissionResult<JsonValue> | undefined) {
    if (!result) return sendError(request, reply, failure(ApiErrorCode.DeviceNotReady, "当前实例未配置校准服务。"));
    if (result.status === AdmissionStatus.Rejected) return sendError(request, reply, result.error);
    return send(ApiWriteResponseSchema, reply, 202, { service_instance_id: options.service_instance_id, request_id: id.toLowerCase(), request_registered: true, data: result.record });
  }
  app.post<{ Body: Static<typeof HoleCaptureHttpSchema> }>(calibrationPath + "/holes/capture",
    { onRequest: guard(Capability.ConfigManage), schema: { body: HoleCaptureHttpSchema } }, async (request, reply) => {
      const { service_instance_id, request_id, ...input } = request.body;
      const result = await options.application.calibration?.captureHole({ service_instance_id, request_id, principal: principal(request) }, input);
      return calibrationReceipt(request, reply, request_id, result);
    });
  app.post<{ Body: Static<typeof HolePlanInputSchema> }>(calibrationPath + "/holes/preview",
    { onRequest: guard(Capability.ConfigManage), schema: { body: HolePlanInputSchema } }, async (request, reply) => {
      const result = await options.application.holeRegistration?.preview(principal(request), request.body);
      return result ? query(request, reply, HolePlanResponseSchema, result)
        : sendError(request, reply, failure(ApiErrorCode.DeviceNotReady, "当前实例未配置孔心登记。"));
    });
  app.post<{ Body: Static<typeof HolePlanCommitSchema> }>(calibrationPath + "/holes/commit",
    { onRequest: guard(Capability.ConfigManage), schema: { body: HolePlanCommitSchema } }, async (request, reply) => {
      const { service_instance_id, request_id, ...input } = request.body;
      const result = await options.application.holeRegistration?.commit({ service_instance_id, request_id, principal: principal(request) }, input);
      return calibrationReceipt(request, reply, request_id, result);
    });
  app.post<{ Body: Static<typeof CalibrationSaveHttpSchema> }>(calibrationPath + "/save", { onRequest: guard(Capability.ConfigManage), schema: { body: CalibrationSaveHttpSchema } }, async (request, reply) => {
    const { request_id, service_instance_id, ...input } = request.body;
    const result = await options.application.calibration?.save({ request_id, service_instance_id, principal: principal(request) }, input);
    return calibrationReceipt(request, reply, request_id, result);
  });
  app.post<{ Body: Static<typeof CalibrationPublishHttpSchema> }>(calibrationPath + "/publish", { onRequest: guard(Capability.ConfigManage), schema: { body: CalibrationPublishHttpSchema } }, async (request, reply) => {
    const { request_id, service_instance_id, ...input } = request.body;
    const result = await options.application.calibration?.publish({ request_id, service_instance_id, principal: principal(request) }, input);
    return calibrationReceipt(request, reply, request_id, result);
  });
  app.post<{ Body: Static<typeof CalibrationSettingsHttpSchema> }>(calibrationPath + "/settings", { onRequest: guard(Capability.ConfigManage), schema: { body: CalibrationSettingsHttpSchema } }, async (request, reply) => {
    const { request_id, service_instance_id, ...input } = request.body;
    const result = await options.application.calibration?.settings({ request_id, service_instance_id, principal: principal(request) }, input);
    return calibrationReceipt(request, reply, request_id, result);
  });
  app.post<{ Body: Static<typeof CalibrationMoveHttpSchema> }>(calibrationPath + "/move", { onRequest: guard(Capability.ConfigManage), schema: { body: CalibrationMoveHttpSchema } }, async (request, reply) => {
    const { request_id, service_instance_id, ...input } = request.body;
    const result = await options.application.calibration?.move({ request_id, service_instance_id, principal: principal(request) }, input);
    return calibrationReceipt(request, reply, request_id, result);
  });
  app.post<{ Body: Static<typeof DispositionHttpSchema> }>(calibrationPath + "/disposition", { onRequest: guard(Capability.ConfigManage), schema: { body: DispositionHttpSchema } }, async (request, reply) => {
    const { request_id, service_instance_id, ...input } = request.body;
    const result = await options.application.calibration?.disposition?.({ request_id, service_instance_id, principal: principal(request) }, input);
    return calibrationReceipt(request, reply, request_id, result);
  });
  app.post<{ Body: Static<typeof CalibrationReconnectHttpSchema> }>(calibrationPath + "/reconnect", { onRequest: guard(Capability.ConfigManage), schema: { body: CalibrationReconnectHttpSchema } }, async (request, reply) => {
    const { request_id, service_instance_id, ...input } = request.body;
    const result = await options.application.calibration?.reconnect?.({ request_id, service_instance_id, principal: principal(request) }, input);
    return calibrationReceipt(request, reply, request_id, result);
  });
  app.get("/v1/diagnostics/incidents", { onRequest: guard(Capability.ConfigManage) }, async (request, reply) => {
    const data = options.incidents?.snapshot();
    return data ? send(ManagementDiagnosticsResponseSchema, reply, 200, { service_instance_id: options.service_instance_id, data })
      : sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "本实例未配置补充诊断。"));
  });
  app.get<{ Querystring: { cursor?: string } }>("/v1/diagnostics/timeline", {
    onRequest: guard(Capability.ConfigManage), schema: { querystring: DiagnosticTimelineQuerySchema },
  }, async (request, reply) => {
    const result = await options.application.timeline?.(principal(request), request.query.cursor);
    return result ? query(request, reply, DiagnosticTimelineResponseSchema, result)
      : sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "本实例未提供已持久化运行日志。"));
  });
  app.get<{ Querystring: StorageDiagnosticQuery }>("/v1/diagnostics", {
    onRequest: guard(Capability.TaskRead), schema: { querystring: StorageDiagnosticQuerySchema },
  }, async (request, reply) => {
    const data = options.diagnostics?.(request.query.view ?? DiagnosticView.Records);
    return data ? send(StorageDiagnosticResponseSchema, reply, 200, { service_instance_id: options.service_instance_id, data })
      : sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "本实例未提供存储故障诊断。"));
  });
  app.post<{ Params: Static<typeof CredentialTargetSchema>; Body: Static<typeof CredentialUpdateHttpSchema> }>(credentialPath, {
    onRequest: guard(Capability.CredentialsManage), schema: { params: CredentialTargetSchema, body: CredentialUpdateHttpSchema },
  }, async (request, reply) => {
    const { request_id, service_instance_id, expected_credential_version } = request.body;
    const result = await options.application.changeCredential?.({ request_id, service_instance_id, principal: principal(request) },
      { ...request.params, expected_credential_version });
    if (!result) return sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "凭据管理不可用。"));
    if (result.status === AdmissionStatus.Rejected) return sendError(request, reply, result.error);
    return send(ApiWriteResponseSchema, reply, 202, { service_instance_id: options.service_instance_id,
      request_id: request_id.toLowerCase(), request_registered: true, data: result.record });
  });
  app.post<{ Body: ServiceShutdownHttp }>(shutdownPath, {
    onRequest: guard(Capability.ServiceShutdown), schema: { body: ServiceShutdownHttpSchema },
  }, async (request, reply) => {
    const stop = options.requestStop;
    if (!stop || !options.application.shutdownService) {
      return sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "无法核对停机前置状态。"));
    }
    const { service_instance_id, request_id, reason } = request.body;
    const result = await options.application.shutdownService({ service_instance_id, request_id, principal: principal(request) }, reason);
    if (result.status === AdmissionStatus.Rejected) return sendError(request, reply, result.error);
    if (result.record.result) {
      if (reply.raw.destroyed) stop();
      else {
        reply.raw.once("finish", stop);
        reply.raw.once("close", stop);
      }
    }
    return send(ApiWriteResponseSchema, reply, 202, { service_instance_id: options.service_instance_id,
      request_id: request_id.toLowerCase(), request_registered: true, data: result.record });
  });
  app.post<{ Body: PlanPreflightInput }>("/v1/plans/preflight", { onRequest: guard(Capability.TaskRead), schema: { body: PlanPreflightInputSchema } },
    async (request, reply) => query(request, reply, PlanPreflightResponseSchema,
      await options.application.query(ServiceOperation.PlanPreflight, principal(request), request.body)));
  app.post<{ Body: PlanPreviewInput }>("/v1/plans/preview", { onRequest: guard(Capability.TaskRead), schema: { body: PlanPreviewInputSchema } },
    async (request, reply) => query(request, reply, PlanPreviewResponseSchema,
      await options.application.query(ServiceOperation.PlanPreview, principal(request), request.body)));
  app.get<{ Querystring: Static<typeof LabDataSchemaQuerySchema> }>("/v1/lab-data/schema",
    { onRequest: guard(Capability.TaskRead), schema: { querystring: LabDataSchemaQuerySchema } }, async (request, reply) => {
      const { name } = request.query;
      return send(LabDataSchemaResponseSchema, reply, 200, { service_instance_id: options.service_instance_id,
        data: { name, schema: labDataSchemas[name] } });
    });
  app.get<{ Querystring: { limit?: string; cursor?: string } }>("/v1/lab-data/layout",
    { onRequest: guard(Capability.TaskRead), schema: { querystring: pageQuerySchema } }, async (request, reply) => {
      const { limit, ...input } = request.query;
      return query(request, reply, LayoutResponseSchema, await options.application.query(ServiceOperation.LabLayoutGet, principal(request),
        { ...input, ...(limit === undefined ? {} : { limit: Number(limit) }) }));
    });
  app.post<{ Body: LabExportHttp }>(labExportsPath, { onRequest: guard(Capability.DataEdit), schema: { body: LabExportHttpSchema } },
    async (request, reply) => {
      const { service_instance_id, request_id, ...input } = request.body;
      const result = await options.application.createLabExport?.({ service_instance_id, request_id, principal: principal(request) }, input);
      if (!result) return sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "现场数据导出不可用。"));
      if (result.status === AdmissionStatus.Rejected) return sendError(request, reply, result.error);
      return send(ApiWriteResponseSchema, reply, 202, { service_instance_id: options.service_instance_id,
        request_id: request_id.toLowerCase(), request_registered: true, data: result.record });
    });
  app.get<{ Params: { export_id: string } }>(labExportsPath + "/:export_id", { onRequest: guard(Capability.DataEdit),
    schema: { params: Type.Object({ export_id: Uuid }, { additionalProperties: false }) } }, async (request, reply) => {
    const result = await options.application.readLabExport?.(principal(request), request.params.export_id);
    if (!result) return sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "现场数据导出不可用。"));
    if (result.status === QueryStatus.Rejected) return sendError(request, reply, result.error);
    const { receipt, bytes } = result.data;
    return reply.type(exportMedia[receipt.format]).header("content-disposition", `attachment; filename="${receipt.export_id}.${receipt.format}"`)
      .send(Buffer.from(bytes));
  });
  const importBytes = () => options.import_bytes ?? 1024 * 1024;
  app.get(labImportsPath + "/limits", { onRequest: guard(Capability.DataEdit) }, (_request, reply) =>
    send(LabImportLimitsResponseSchema, reply, 200, { service_instance_id: options.service_instance_id, data: { import_bytes: importBytes() } }));
  app.register(async imports => {
    imports.addContentTypeParser(workbookMedia, { parseAs: "buffer" }, (_request, body, done) => done(null, body));
    const onImport = (commit: boolean) => ({ onRequest: [guard(Capability.DataEdit), workbooks.header(commit)],
      bodyLimit: Number.MAX_SAFE_INTEGER, preParsing: async (request: FastifyRequest, reply: FastifyReply, payload: Readable) => {
        const limit = importBytes();
        if (Number(request.headers["content-length"]) > limit) {
          reply.header("connection", "close");
          throw importTooLarge();
        }
        return Readable.from(boundedImport(payload, limit), { objectMode: false });
      }, preValidation: workbooks.normalize.bind(workbooks) });
    imports.post<{ Body: LabImportHttp }>(labImportsPath, { ...onImport(true), schema: { body: LabImportHttpSchema } }, async (request, reply) => {
      const { service_instance_id, request_id, ...input } = request.body;
      const result = await options.application.commitLabImport?.({ service_instance_id, request_id, principal: principal(request) }, input);
      if (!result) return sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "现场数据导入不可用。"));
      if (result.status === AdmissionStatus.Rejected) return sendError(request, reply, result.error);
      return send(ApiWriteResponseSchema, reply, 202, { service_instance_id: options.service_instance_id,
        request_id: request_id.toLowerCase(), request_registered: true, data: result.record });
    });
    imports.post<{ Body: LabImportInput }>(labImportsPath + "/preview", onImport(false),
      async (request, reply) => query(request, reply, LabImportPreviewResponseSchema,
        await options.application.query(ServiceOperation.LabImportPreview, principal(request), request.body)));
  });
  app.post<{ Body: LabChangesHttp }>(labChangesPath, { onRequest: guard(Capability.DataEdit), schema: { body: LabChangesHttpSchema } },
    async (request, reply) => {
      const { service_instance_id, request_id, ...input } = request.body;
      const result = await options.application.commitLabChanges?.({ service_instance_id, request_id, principal: principal(request) }, input);
      if (!result) return sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "现场目录不可写。"));
      if (result.status === AdmissionStatus.Rejected) return sendError(request, reply, result.error);
      return send(ApiWriteResponseSchema, reply, 202, { service_instance_id: options.service_instance_id,
        request_id: request_id.toLowerCase(), request_registered: true, data: result.record });
    });
  app.post<{ Body: LabChangesInput }>("/v1/lab-data/changes/preview", { onRequest: guard(Capability.DataEdit) },
    async (request, reply) => query(request, reply, LabChangesPreviewResponseSchema,
      await options.application.query(ServiceOperation.LabChangesPreview, principal(request), request.body)));
  for (const section of catalogSections) {
    app.get<{ Querystring: { id?: string; limit?: string; cursor?: string } }>(`/v1/lab-data/${section}`, {
      onRequest: guard(Capability.TaskRead),
      schema: { querystring: Type.Union([Type.Object({ id: Uuid }, { additionalProperties: false }),
        pageQuerySchema]) },
    }, async (request, reply) => {
      const { limit, ...filters } = request.query;
      return query(request, reply, CatalogResponseSchema, await options.application.query(ServiceOperation.CatalogGet, principal(request),
        { section, ...filters, ...(limit === undefined ? {} : { limit: Number(limit) }) }));
    });
  }
  app.get<{ Querystring: { task_id?: string; limit?: string; cursor?: string } }>("/v1/layout",
    { onRequest: guard(Capability.TaskRead), schema: { querystring: layoutQuerySchema } }, async (request, reply) => {
      const { limit, ...input } = request.query;
      return query(request, reply, LayoutResponseSchema, await options.application.query(ServiceOperation.LayoutGet, principal(request),
        { ...input, ...(limit === undefined ? {} : { limit: Number(limit) }) }));
    });
  app.get("/v1/vision/capabilities", { onRequest: guard(Capability.TaskRead), schema: { querystring: Type.Object({}, { additionalProperties: false }) } },
    (_request, reply) => send(VisionCapabilitiesResponseSchema, reply, 200, {
      service_instance_id: options.service_instance_id, data: visionCapabilities(options.publicConfig?.()?.media.recording_defaults),
    }));
  app.get("/v1/cameras", { onRequest: guard(Capability.TaskRead) }, async (request, reply) => {
    const data = await options.cameras?.list(principal(request).purpose) ?? { items: [] };
    const denied = options.authority.authorize(principal(request), Capability.TaskRead);
    return denied ? sendError(request, reply, denied) : send(CameraDirectoryResponseSchema, reply, 200, { service_instance_id: options.service_instance_id, data });
  });
  type CameraParams = Static<typeof CameraIdSchema>;
  app.get<{ Params: CameraParams }>("/v1/cameras/:camera_id/frame", { onRequest: guard(Capability.TaskRead),
    schema: { params: CameraIdSchema } }, async (request, reply) => {
    if (!options.cameras) return sendError(request, reply, failure(ApiErrorCode.DeviceNotReady, "摄像头采集未配置。"));
    const actor = principal(request);
    const stopped = new AbortController(), close = () => stopped.abort();
    reply.raw.once("close", close);
    try {
      const result = await options.cameras.snapshot(request.params.camera_id, actor.purpose,
        () => options.authority.authorize(actor, Capability.TaskRead) === null, stopped.signal);
      if ("error" in result) return sendError(request, reply, result.error);
      return send(CameraFrameResponseSchema, reply.header("cache-control", "no-store"), 200, { service_instance_id: options.service_instance_id, data: result });
    } finally { reply.raw.off("close", close); }
  });
  app.post<{ Body: Static<typeof CalibrationRequestSchema> }>("/v1/measurements/standard-curve/calibrations", {
    onRequest: guard(Capability.TaskRead), schema: { body: CalibrationRequestSchema },
  }, async (request, reply) => {
    if (!options.standardCurve) return sendError(request, reply, failure(ApiErrorCode.DeviceNotReady, "摄像头采集未配置。"));
    const outcome = await options.standardCurve.calibrate(request.body);
    if (!outcome.ok) return sendError(request, reply, failure(ApiErrorCode.DeviceNotReady, outcome.error.message));
    return send(CalibrationReplyResponseSchema, reply.header("cache-control", "no-store"), 200,
      { service_instance_id: options.service_instance_id, data: outcome.value });
  });
  app.post<{ Body: Static<typeof AnalysisRequestSchema> }>("/v1/measurements/standard-curve", {
    onRequest: guard(Capability.TaskRead), schema: { body: AnalysisRequestSchema },
  }, async (request, reply) => {
    if (!options.standardCurve) return sendError(request, reply, failure(ApiErrorCode.DeviceNotReady, "摄像头采集未配置。"));
    const outcome = await options.standardCurve.analyze(request.body);
    if (!outcome.ok) return sendError(request, reply, failure(ApiErrorCode.DeviceNotReady, outcome.error.message));
    return send(AnalysisReplyResponseSchema, reply.header("cache-control", "no-store"), 200,
      { service_instance_id: options.service_instance_id, data: outcome.value });
  });  app.post<{ Params: CameraParams; Body: Static<typeof CameraSettingsHttpSchema> }>(cameraSettingsPath, {
    onRequest: guard(Capability.ConfigManage), schema: { params: CameraIdSchema, body: CameraSettingsHttpSchema },
  }, async (request, reply) => {
    const { service_instance_id, request_id, ...settings } = request.body;
    const result = await options.application.updateCamera?.({ service_instance_id, request_id, principal: principal(request) },
      request.params.camera_id, settings);
    if (!result) return sendError(request, reply, failure(ApiErrorCode.DeviceNotReady, "摄像头采集未配置。"));
    if (result.status === AdmissionStatus.Rejected) return sendError(request, reply, result.error);
    return send(ApiWriteResponseSchema, reply, 202, { service_instance_id: options.service_instance_id,
      request_id: request_id.toLowerCase(), request_registered: true, data: result.record });
  });
  app.get<{ Querystring: { limit?: string; cursor?: string } }>("/v1/vision/models", {
    onRequest: guard(Capability.TaskRead), schema: { querystring: Type.Object({ limit: logQuerySchema.properties.limit,
      cursor: Type.Optional(PageCursorSchema) }, { additionalProperties: false }) },
  }, async (request, reply) => {
    const { limit, cursor } = request.query;
    return query(request, reply, VisionModelListResponseSchema, await options.application.query(ServiceOperation.VisionModelsList, principal(request), {
      ...(cursor === undefined ? {} : { cursor }), ...(limit === undefined ? {} : { limit: Number(limit) }),
    }));
  });
  app.get<{ Params: { model_id: string } }>("/v1/vision/models/:model_id", {
    onRequest: guard(Capability.TaskRead), schema: { params: VisionModelGetInputSchema },
  }, async (request, reply) => query(request, reply, VisionModelResponseSchema,
    await options.application.query(ServiceOperation.VisionModelGet, principal(request), request.params)));
  app.get<{ Querystring: { limit?: string; cursor?: string } }>(projectCreatePath, { onRequest: guard(Capability.TaskRead), schema: { querystring: pageQuerySchema } },
    async (request, reply) => {
      const { limit, ...rest } = request.query;
      return query(request, reply, VisionProjectListResponseSchema, await options.application.query(ServiceOperation.VisionProjectsList, principal(request),
        { ...rest, ...(limit === undefined ? {} : { limit: Number(limit) }) }));
    });
  app.post<{ Body: VisionProjectCreateHttp }>(projectCreatePath, {
    onRequest: guard(Capability.DataEdit), schema: { body: VisionProjectCreateHttpSchema },
  }, async (request, reply) => {
    const { service_instance_id, request_id, ...input } = request.body;
    const result = await options.application.createVisionProject?.({ service_instance_id, request_id, principal: principal(request) }, input);
    if (!result) return sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "视觉项目存储不可用。"));
    if (result.status === AdmissionStatus.Rejected) return sendError(request, reply, result.error);
    return send(ApiWriteResponseSchema, reply, 202, { service_instance_id: options.service_instance_id,
      request_id: request_id.toLowerCase(), request_registered: true, data: result.record });
  });
  app.post<{ Body: VisionProjectVersionHttp; Params: { project_id: string } }>(projectVersionPath, {
    onRequest: guard(Capability.DataEdit), schema: { body: VisionProjectVersionHttpSchema, params: Type.Object({ project_id: Uuid }, { additionalProperties: false }) },
  }, async (request, reply) => {
    const { service_instance_id, request_id, ...input } = request.body;
    const result = await options.application.newVisionProjectVersion?.({ service_instance_id, request_id, principal: principal(request) },
      { ...input, vision_project_id: request.params.project_id });
    if (!result) return sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "视觉项目存储不可用。"));
    if (result.status === AdmissionStatus.Rejected) return sendError(request, reply, result.error);
    return send(ApiWriteResponseSchema, reply, 202, { service_instance_id: options.service_instance_id,
      request_id: request_id.toLowerCase(), request_registered: true, data: result.record });
  });
  app.post<{ Body: VisionProjectInput }>("/v1/vision/projects/preview", { onRequest: guard(Capability.TaskRead) },
    async (request, reply) => query(request, reply, VisionProjectPreviewResponseSchema,
      await options.application.query(ServiceOperation.VisionProjectPreview, principal(request), request.body)));
  app.get<{ Params: { project_id: string; version: string } }>("/v1/vision/projects/:project_id/versions/:version", {
    onRequest: guard(Capability.TaskRead), schema: { params: Type.Object({ project_id: Uuid, version: { ...PositiveDecimalInteger, maxLength: 16 } }, { additionalProperties: false }) },
  }, async (request, reply) => query(request, reply, VisionProjectResponseSchema,
    await options.application.query(ServiceOperation.VisionProjectGet, principal(request), {
      vision_project_id: request.params.project_id, vision_project_version: Number(request.params.version),
    })));
  app.get<{ Querystring: { scope?: ReconciliationScope; limit?: string; cursor?: string } }>("/v1/reconciliations", {
    onRequest: guard(Capability.TaskRead), schema: { querystring: Type.Object({ ...ReconciliationListInputSchema.properties,
      limit: logQuerySchema.properties.limit }, { additionalProperties: false }) },
  }, async (request, reply) => {
    const { limit, ...input } = request.query;
    return query(request, reply, ReconciliationListResponseSchema, await options.application.query(ServiceOperation.ReconciliationsList, principal(request),
      { ...input, ...(limit === undefined ? {} : { limit: Number(limit) }) }));
  });
  app.post<{ Params: ReconciliationGetInput; Body: ReconciliationSubmitHttp }>(reconciliationSubmitPath, {
    onRequest: guard(Capability.ReconciliationSubmit),
    schema: { params: ReconciliationGetInputSchema, body: ReconciliationSubmitHttpSchema },
  }, async (request, reply) => {
    const { service_instance_id, request_id, ...input } = request.body;
    const result = await options.application.submitReconciliation?.({ service_instance_id, request_id, principal: principal(request) },
      { ...input, reconciliation_id: request.params.reconciliation_id });
    if (!result) return sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "核对登记不可用。"));
    if (result.status === AdmissionStatus.Rejected) return sendError(request, reply, result.error);
    return send(ApiWriteResponseSchema, reply, 202, { service_instance_id: options.service_instance_id,
      request_id: request_id.toLowerCase(), request_registered: true, data: result.record });
  });
  app.get<{ Params: ReconciliationGetInput }>("/v1/reconciliations/:reconciliation_id", {
    onRequest: guard(Capability.TaskRead), schema: { params: ReconciliationGetInputSchema },
  }, async (request, reply) => query(request, reply, ReconciliationResponseSchema,
    await options.application.query(ServiceOperation.ReconciliationGet, principal(request), request.params)));
  app.get<{ Querystring: Record<string, never> }>("/v1/devices", { onRequest: guard(Capability.TaskRead), schema: { querystring: DeviceListInputSchema } },
    async (request, reply) => query(request, reply, DeviceListResponseSchema,
      await options.application.query(ServiceOperation.DevicesGet, principal(request), request.query)));
  app.get<{ Params: TaskGetInput }>("/v1/tasks/:task_id", { onRequest: guard(Capability.TaskRead), schema: { params: TaskGetInputSchema } },
    async (request, reply) => query(request, reply, TaskResponseSchema,
      await options.application.query(ServiceOperation.TaskGet, principal(request), request.params)));
  app.get<{ Params: { artifact_id: string } }>("/v1/artifacts/:artifact_id/content", { onRequest: guard(Capability.TaskRead),
    schema: { params: Type.Object({ artifact_id: Uuid }, { additionalProperties: false }) } }, async (request, reply) => {
    const control = new AbortController();
    reply.raw.once("close", () => control.abort());
    const result = await options.application.readArtifactContent?.(principal(request), request.params.artifact_id, request.headers.range, control.signal);
    if (!result) return sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "产物读取尚未就绪。"));
    if (result.status === QueryStatus.Rejected) return sendError(request, reply, result.error);
    const content = result.data;
    reply.header("accept-ranges", "bytes");
    if (content.status === 416) return reply.code(416).header("content-range", `bytes */${content.size}`).send();
    if (content.status === 206) reply.header("content-range", `bytes ${content.start}-${content.end}/${content.size}`);
    return reply.code(content.status).type(content.media).header("content-length", content.end - content.start + 1)
      .header("content-disposition", `attachment; filename="${content.filename}"`).send(Readable.from(content.body, { objectMode: false }));
  });
  type TaskPageRequest = { Params: TaskGetInput; Querystring: { limit?: string; cursor?: string } };
  const taskPageOptions = { onRequest: guard(Capability.TaskRead), schema: { params: TaskGetInputSchema, querystring: logQuerySchema } };
  const taskPageInput = (request: FastifyRequest<TaskPageRequest>) => {
    const { limit, ...rest } = request.query;
    return { ...request.params, ...rest, ...(limit === undefined ? {} : { limit: Number(limit) }) };
  };
  app.get<TaskPageRequest>("/v1/tasks/:task_id/logs", taskPageOptions, async (request, reply) =>
    query(request, reply, TaskLogsResponseSchema, await options.application.query(ServiceOperation.TaskLogsGet, principal(request), taskPageInput(request))));
  app.get<TaskPageRequest>("/v1/tasks/:task_id/vision-results", taskPageOptions, async (request, reply) =>
    query(request, reply, VisionResultsResponseSchema, await options.application.query(ServiceOperation.VisionResultsGet, principal(request), taskPageInput(request))));
  app.get<TaskPageRequest>("/v1/tasks/:task_id/artifacts", taskPageOptions, async (request, reply) =>
    query(request, reply, VisionArtifactListResponseSchema, await options.application.query(ServiceOperation.VisionArtifactsGet, principal(request), taskPageInput(request))));
  app.get<{ Params: RequestGetInput }>("/v1/requests/:purpose/:request_id", { schema: { params: RequestGetInputSchema } },
    async (request, reply) => query(request, reply, RequestResponseSchema,
      await options.application.query(ServiceOperation.RequestGet, principal(request), request.params)));
  app.post<{ Body: TaskSubmitInput & { service_instance_id: string; request_id: string } }>("/v1/tasks",
    { onRequest: guard(Capability.TaskManage), schema: { body: TaskSubmitHttpSchema } }, async (request, reply) => {
      const { service_instance_id, request_id, ...input } = request.body;
      const result = await options.application.submit(ServiceOperation.TaskSubmit, { service_instance_id, request_id, principal: principal(request) }, input);
      if (result.status === AdmissionStatus.Rejected) return sendError(request, reply, result.error);
      return send(ApiWriteResponseSchema, reply, 202, {
        service_instance_id: options.service_instance_id, request_id: request_id.toLowerCase(), request_registered: true, data: result.record,
      });
    });
  for (const operation of waitControls) {
    app.post<{ Params: TaskGetInput; Body: TaskControlHttp }>(waitControlPath(operation),
      { onRequest: guard(Capability.TaskManage), schema: { params: TaskGetInputSchema, body: TaskControlHttpSchema } }, async (request, reply) => {
        const { service_instance_id, request_id, expected_task_version } = request.body;
        const application = options.application;
        if (!application.controlTask) return sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "等待任务控制不可用。"));
        const result = await application.controlTask(operation, { service_instance_id, request_id, principal: principal(request) },
          { task_id: request.params.task_id, expected_task_version });
        if (result.status === AdmissionStatus.Rejected) return sendError(request, reply, result.error);
        return send(ApiWriteResponseSchema, reply, 202, {
          service_instance_id: options.service_instance_id, request_id: request_id.toLowerCase(), request_registered: true, data: result.record,
        });
      });
  }
  function controlResponse(request: FastifyRequest, reply: FastifyReply, request_id: string, result: AdmissionResult<TaskControlView>) {
    if (result.status === AdmissionStatus.Rejected) return sendError(request, reply, result.error);
    return send(ApiWriteResponseSchema, reply, 202, { service_instance_id: options.service_instance_id,
      request_id: request_id.toLowerCase(), request_registered: true, data: result.record });
  }
  app.post<{ Params: TaskGetInput; Body: TaskResumeHttp }>(resumePath,
    { onRequest: guard(Capability.TaskManage), schema: { params: TaskGetInputSchema, body: TaskResumeHttpSchema } }, async (request, reply) => {
      const { service_instance_id, request_id, ...input } = request.body;
      const context = { service_instance_id, request_id, principal: principal(request) }, task_id = request.params.task_id;
      const application = options.application;
      const operation = { task_id, ...input };
      const result = "pause_id" in operation
        ? isDropwiseResume(operation) ? await application.resumeDropwise?.(context, operation) : await application.resumeTitration?.(context, operation)
        : await application.controlTask?.(TaskCommitOperation.Resume, context, operation);
      return result ? controlResponse(request, reply, request_id, result)
        : sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "任务恢复不可用。"));
    });
  app.post<{ Params: TaskGetInput; Body: TitrationBudgetManagementHttp }>(budgetPath,
    { onRequest: guard(Capability.TaskManage), schema: { params: TaskGetInputSchema, body: TitrationBudgetManagementHttpSchema } }, async (request, reply) => {
      const { service_instance_id, request_id, ...input } = request.body;
      const result = await options.application.reviseTitrationBudget?.({ service_instance_id, request_id, principal: principal(request) },
        { task_id: request.params.task_id, ...input });
      return result ? controlResponse(request, reply, request_id, result)
        : sendError(request, reply, failure(ApiErrorCode.StorageUnavailable, "滴定预算修订不可用。"));
    });
  if (vision) {
    app.get("/v1/events", { websocket: true, onRequest: guard(Capability.VisionBusiness), preHandler: async (request, reply) => {
      if (request.ws && !vision.available()) return sendError(request, reply, failure(ApiErrorCode.ResourceLimit, "视觉连接已占用。"));
    } }, (socket, request) => vision.connect(socket, options.authority, principal(request), options.service_instance_id));
  }
  await app.listen({ host: "127.0.0.1", port: options.port ?? 0 });
  return app;
}
