import { PreflightPage, PreflightRole, type PlanPreflightInput, type PlanPreflightView, type PreflightIssue } from "../../../contracts/src/plan-preflight.js";
import { fieldIssue, fieldIssues, inspectPlanResources, preflightIssue, resumeGeometryIssue } from "./plan-preflight.js";
import { publishedEntity } from "../domain/published-entity.js";
import { ServiceCalibration, type CalibrationPort } from "./service-calibration.js";
import { ServiceHoleRegistration } from "./service-hole-registration.js";
import type { FixedPlan } from "../../../contracts/src/simulation-task.js";
import { pausedForTitrationReadiness, titrationResumeState, TitrationInspectionError } from "./actions/titration/index.js";
import { ValidatedTaskDefinition } from "../domain/validated-task.js";
import { ApiErrorCode, RequestStatus } from "../../../contracts/src/runtime.js";
import type { ConfigReloadReceipt } from "../../../contracts/src/service-config.js";
import { CredentialUpdateSchema, type CredentialUpdate, type CredentialReceipt } from "../../../contracts/src/credential-update.js";
import { ShutdownReasonSchema, type ServiceShutdownAccepted } from "../../../contracts/src/service-shutdown.js";
import { QueryStatus, ServiceCapability, ServiceOperation } from "../../../contracts/src/service-requests.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { residueDispositionAvailable } from "./tasks/titration/dispose-titration-residue.js";
import type { ApiError, Principal, RequestContext } from "../../../contracts/src/runtime.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { Plan } from "../../../contracts/src/plan.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import type { Correlation } from "../../../contracts/src/journal.js";
import { sameValue } from "../domain/collections.js";
import { prepareUvTaskControl, uvActiveUnit } from "./tasks/actions/uv-task-control.js";
import { cancelPausedTitration } from "./tasks/core/cancel-paused-titration.js";
import { titrationTransferControl, prepareTitrationSegmentControl, titrationActiveSegment } from "./tasks/titration/titration-segment-control.js";
import { idleTitrationWindow, prepareTitrationWindowControl } from "./tasks/titration/titration-window-control.js";
import {
  prepareWaterBoundaryControl, settledWaterBoundaryPause, waterControlUnit, type WaterDriver,
} from "./tasks/transfer/water/index.js";
import { prepareShakeTaskControl, shakeActiveHalf, shakeIdleDwell, shakePausedHalf } from "./tasks/actions/shake-task-control.js";
import {
  cleanActiveBoundary, cleanPausedBoundary, prepareStandaloneCleanControl, type StandaloneCleanDriver,
} from "./tasks/cleaning/index.js";
import { addActiveBoundary, addPausedBoundary, prepareAddBoundaryControl, type AddDriver } from "./tasks/transfer/add/index.js";
import {
  dropwiseDispositionAvailable, dropwiseActiveBoundary, dropwisePausedBoundary, prepareDropwiseBoundaryControl,
  type DropwiseDriver,
} from "./tasks/transfer/dropwise/index.js";
import { dropwiseResiduePause, DropwiseIntakeError, DropwiseIntakeErrorCode, DropwiseInspectionError } from "./actions/dropwise/index.js";
import { boundaryResumeReady } from "./tasks/core/boundary-resume.js";
import { prepareStartupControl, startupActiveArm, startupPausedArm } from "./tasks/actions/startup-task-control.js";
import type { TaskBusinessDraft } from "../../../contracts/src/task-commit.js";
import type { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { DeviceListInputSchema, PlanPreviewInputSchema, RequestGetInputSchema, TaskGetInputSchema, TaskSubmitInputSchema } from "../../../contracts/src/service-requests.js";
import type { RequestRecord } from "../../../contracts/src/runtime.js";
import type { OperationInput, OperationOutput, QueryOperation, QueryResult, SubmitOperation, TaskAcceptedView, TaskSubmitInput, TaskView } from "../../../contracts/src/service-requests.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import type { TaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { fillPlanDefaults } from "../domain/fixed-plan.js";
import { planWaterPreClean } from "../domain/water-route.js";
import { requiredActionResources } from "../domain/startup-resources.js";
import { RuntimeFailureLog, technicalFailureCode } from "../domain/runtime-failures.js";
import { RuntimeFailureKind } from "../../../contracts/src/runtime-failures.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { analyzeTaskAcceptanceResources } from "../domain/task-acceptance-resources.js";
import { AdmissionStatus } from "../ports/admission.js";
import type { AdmissionExecution, AdmissionResult, RequestAdmissionPort, SerialCoordinator } from "../ports/admission.js";
import type { Clock } from "../ports/clock.js";
import type { ArtifactContent, ReadArtifactContent, ServiceApplicationPort } from "../ports/requests.js";
import type { SimulationBusinessPort } from "../ports/storage.js";
import type { TaskLogQueryPort } from "../ports/task-logs.js";
import type { VisionRecording } from "../../../contracts/src/vision-project.js";
import { TaskLogsGetInputSchema } from "../../../contracts/src/task-log.js";
import type { ActionContext } from "./actions/core/index.js";
import { ActionRegistry } from "./actions/index.js";
import { ServiceCatalogQuery, type PublishedLabRecords } from "./service-catalog-query.js";
import type { WriteResult } from "../../../contracts/src/journal.js";
import type { LabCommitDraft } from "../../../contracts/src/lab-data-commit.js";
import type { LabImportInput } from "../../../contracts/src/lab-data-import.js";
import type { LabChangesInput } from "../../../contracts/src/lab-data-changes.js";
import { ServiceLabExport, type LabExportStore } from "./service-lab-export.js";
import type { LabExportInput } from "../../../contracts/src/lab-data-export.js";
import { ServiceLabChanges } from "./service-lab-changes.js";
import { LabImportPreviewQuery } from "./service-lab-import.js";
import { LabChangesPreviewQuery } from "./service-lab-changes-preview.js";
import { LabLayoutQuery, ServiceLayoutQuery, type LayoutQueryOptions } from "./service-layout-query.js";
import type { SavedVisionArtifact } from "../../../contracts/src/vision-artifact.js";
import type { SavedVisionResult } from "../../../contracts/src/vision-result.js";
import { VisionArtifactsQuery, VisionResultsQuery } from "./service-vision-results-query.js";
import { VisionProjectsListQuery, VisionModelGetQuery, VisionModelsListQuery } from "./service-vision-model-query.js";
import { ReconciliationGetQuery, ReconciliationListQuery } from "./service-reconciliation-query.js";
import { ServiceReconciliationSubmission } from "./service-reconciliation-submit.js";
import type { RecordReconciliation } from "./service-reconciliation-submit.js";
import type { ReconciliationSubmitInput } from "../../../contracts/src/reconciliation-submit.js";
import type { ReconciliationCase, ReconciliationScope, ReconciliationSummary } from "../../../contracts/src/reconciliation-query.js";
import { ServiceQuery } from "./service-query.js";
import { VisionProjectGetInputSchema, VisionProjectInputSchema } from "../../../contracts/src/vision-project.js";
import { previewVisionProject } from "../domain/vision-project-validation.js";
import { ServiceVisionProjectCreation } from "./service-vision-project-creation.js";
import type { VisionProjectCreateInput, VisionProjectVersionInput } from "../../../contracts/src/vision-project-create.js";
import type { VisionProjectWritePort } from "../ports/vision-projects.js";
import type { PreparedServiceTask, ServiceTaskFailureCode } from "./service-task-drivers.js";
import { TaskAcceptanceError } from "./tasks/core/task-acceptance.js";
import type { UvTaskExecutor } from "./tasks/actions/uv-task-executor.js";
import { UvTransitionError, UvTransitionErrorCode } from "./tasks/actions/uv-task-types.js";
import { WaterLifecycleError, WaterLifecycleErrorCode } from "./actions/water/index.js";
import { AddIntakeError, AddIntakeErrorCode, AddInspectionError } from "./actions/add/index.js";
import type { ShakeDriver } from "./tasks/actions/shake-driver.js";
import { WaterPositionError, WaterPositionErrorCode } from "./tasks/primitives/index.js";
import type { StartupDriver } from "./tasks/actions/startup-driver.js";
import { StartupArmError, StartupArmErrorCode } from "./tasks/actions/startup-arm-transition.js";
import { StartupInspectionError } from "./actions/basic/index.js";
import type { TitrationRunDriver } from "./tasks/titration/titration-run-driver.js";
import { ServiceTitrationTaskCode, titrationTaskOutcome } from "./service-task-drivers.js";
import { ServiceTitrationManagement } from "./service-titration-management.js";
import type { DropwiseResumeInput, TitrationBudgetManagementInput, TitrationResumeInput } from "../../../contracts/src/titration-management.js";
import type { ServiceWaitRun } from "./service-wait-run.js";
import { LocalTaskRunStatus } from "./tasks/actions/local-task-runner.js";
import { LocalTaskTransitionError, LocalTaskTransitionErrorCode } from "./tasks/actions/local-task-transition.js";
import { TaskControlInputSchema, TaskControlOperationSchema } from "../../../contracts/src/task-control.js";
import type { TaskControlInput, TaskControlOperation, TaskControlView } from "../../../contracts/src/task-control.js";

const validateWaitControl = createValidator(TaskControlInputSchema);
const validateWaitOperation = createValidator(TaskControlOperationSchema);
const validateShutdownReason = createValidator(ShutdownReasonSchema);
const taskOperationViews = [
  [TaskCommitOperation.Pause, TaskAllowedOperation.Pause],
  [TaskCommitOperation.Resume, TaskAllowedOperation.Resume],
  [TaskCommitOperation.Cancel, TaskAllowedOperation.Cancel],
] as const;

import { CameraOperation, type CameraSettings, type CameraView } from "../../../contracts/src/usb-camera.js";
import type { ServiceCameras } from "./service-cameras.js";

export type ServiceApplicationOptions = Readonly<{
  runtime_failures?: RuntimeFailureLog;
  purpose_can_submit?: (purpose: ClientPurpose) => boolean;
  vision_available?: (mock: boolean) => Promise<boolean>;
  device_available?: () => boolean;
  prepare_field_admission?: (plan: FixedPlan) => Promise<void>;
  field_admission?: (plan: FixedPlan, allowEmptyReadback: boolean) => readonly string[];
  mcp_field_submit_enabled?: () => boolean;
  cameras?: ServiceCameras;
  read_task_receipt?: (purpose: ClientPurpose, request_id: string) => RequestRecord<TaskAcceptedView> | null;
  service_instance_id: string; initial_active_task_id: string | null; admission: RequestAdmissionPort; store: SimulationBusinessPort;
  authorize: (principal: Principal, capability: ServiceCapability.TaskManage | ServiceCapability.TaskRead | ServiceCapability.DataEdit | ServiceCapability.ReconciliationSubmit | ServiceCapability.CredentialsManage | ServiceCapability.ConfigManage) => ApiError | null;
  validateCurrentIdentity: (principal: Principal) => ApiError | null; clock: Clock; uuid: () => string;
  storage: () => Readonly<{ writable: boolean; storage_epoch: number }>;
  lab_writer?: Readonly<{ writable: () => boolean;
    commit: (payload: Omit<LabCommitDraft["payload"], "base_hash">, correlation: LabCommitDraft["correlation"], authorized: () => boolean) => Promise<WriteResult> }>;
  lab_exports?: LabExportStore;
  lab_change_limit?: () => number;
  catalog?: () => PublishedLabRecords;
  resources: () => Readonly<{ snapshot: SimulationSnapshot; resources: TaskAcceptanceResources }>;
  calibration?: CalibrationPort;
  context: (task: SimulationTaskEntity) => Omit<ActionContext, "task" | "now_ms" | "execution_identity">;
  task_logs?: TaskLogQueryPort;
  read_artifact_content?: ReadArtifactContent;
  vision_artifacts?: (task_id: string) => readonly SavedVisionArtifact[];
  vision_results?: (task_id: string) => readonly SavedVisionResult[];
  simulation_device_id?: string;
  vision_projects?: VisionProjectWritePort;
  recording_defaults?: () => VisionRecording;
  reconciliation?: (reconciliation_id?: string) => ReconciliationCase | null;
  list_reconciliations?: (scope: ReconciliationScope) => readonly ReconciliationSummary[];
  check_reconciliation?: (input: ReconciliationSubmitInput) => ApiErrorCode | null;
  record_reconciliation?: RecordReconciliation;
  occupied_task_ids?: () => readonly string[];
  reconciliation_writable?: () => boolean;
  capture_reconciliation_state?: (confirmStop: boolean, authorized: () => boolean, trace: Correlation) => Promise<void>;
  pagination?: LayoutQueryOptions;
  uv_factory?: (input: Readonly<{ store: SimulationBusinessPort; serial: SerialCoordinator; snapshot: SimulationSnapshot }>) => Pick<UvTaskExecutor, "execute">;
  hasTaskUnitRegistration?: (task: SimulationTaskEntity) => boolean;
  water_factory?: (input: Readonly<{ store: SimulationBusinessPort; snapshot: SimulationSnapshot }>) => Pick<WaterDriver, "execute">;
  add_factory?: (input: Readonly<{ store: SimulationBusinessPort; snapshot: SimulationSnapshot }>) => Pick<AddDriver, "execute">;
  dropwise_factory?: (input: Readonly<{ store: SimulationBusinessPort; snapshot: SimulationSnapshot }>) => Pick<DropwiseDriver, "execute">;
  start_factory?: (input: Readonly<{ store: SimulationBusinessPort; snapshot: SimulationSnapshot }>) => Pick<StartupDriver, "execute">;
  confirm_residue_reference?: (position: number, profileVersion: number, trace: Correlation, authorized: () => boolean) => Promise<void>;
  titration_factory?: (input: Readonly<{ store: SimulationBusinessPort; snapshot: SimulationSnapshot; serial: SerialCoordinator; control_signal?: AbortSignal; wait_for_control?: (task: SimulationTaskEntity) => Promise<void> }>) => Pick<TitrationRunDriver, "execute" | "resume" | "reviseAndResume" | "continueResumed"> & Partial<Pick<TitrationRunDriver, "continueEndpoint">>;
  next_titration_control_signal?: () => AbortSignal;
  prepare_config_reload?: (expected: number) => Promise<ApiError | (() => ConfigReloadReceipt)>;
  credential_updates?: Readonly<{ check(input: CredentialUpdate): ApiError | null;
    execute(input: CredentialUpdate, authorized: () => boolean): Promise<AdmissionExecution<CredentialReceipt>> }>;
  shutdown_signal?: AbortSignal;
  shutdown?: Readonly<{ check: () => ApiError | null; closeAdmission: () => void }>;
  wait_for_device_control?: (task: SimulationTaskEntity) => Promise<void>;
  device_control_signal?: (task: SimulationTaskEntity) => AbortSignal;
  clean_factory?: (input: Readonly<{ store: SimulationBusinessPort; snapshot: SimulationSnapshot }>) => Pick<StandaloneCleanDriver, "execute">;
  shake_factory?: (input: Readonly<{ store: SimulationBusinessPort; snapshot: SimulationSnapshot }>) => Pick<ShakeDriver, "execute">;
}>;
const validateCredentialUpdate = createValidator(CredentialUpdateSchema);
const validateSubmit = createValidator(TaskSubmitInputSchema), validatePreview = createValidator(PlanPreviewInputSchema);
const deviceBoundaryControls = Object.freeze({
  [ActionType.Water]: { unit: waterControlUnit, paused: settledWaterBoundaryPause, prepare: prepareWaterBoundaryControl },
  [ActionType.Shake]: { unit: shakeActiveHalf, idle: shakeIdleDwell, paused: shakePausedHalf, prepare: prepareShakeTaskControl },
  [ActionType.Clean]: { unit: cleanActiveBoundary, paused: cleanPausedBoundary, prepare: prepareStandaloneCleanControl },
  [ActionType.Add]: { unit: addActiveBoundary, paused: addPausedBoundary, prepare: prepareAddBoundaryControl },
  [ActionType.Dropwise]: { unit: dropwiseActiveBoundary, paused: dropwisePausedBoundary, prepare: prepareDropwiseBoundaryControl },
  [ActionType.Start]: { unit: startupActiveArm, paused: startupPausedArm, prepare: prepareStartupControl },
});
function hasDeviceBoundaryControl(action: ActionType | undefined): action is keyof typeof deviceBoundaryControls {
  return action !== undefined && Object.hasOwn(deviceBoundaryControls, action);
}
const validateTaskGet = createValidator(TaskGetInputSchema), validateRequestGet = createValidator(RequestGetInputSchema);
const error = (code: ApiErrorCode | ServicePreparationErrorCode, message: string, details: ApiError["details"] = null): ApiError => ({ code, message, details });
const rejected = (failure: ApiError) => ({ status: AdmissionStatus.Rejected, request_registered: false as const, error: failure } as const);
const terminal = (task: SimulationTaskEntity) => task.value.status === TaskStatus.Succeeded
  || task.value.status === TaskStatus.Failed || task.value.status === TaskStatus.Cancelled;
const validateTaskLogs = createValidator(TaskLogsGetInputSchema);
type ServiceQueryOperation = QueryOperation;
class PlanPreflightQuery extends ServiceQuery<ServiceOperation.PlanPreflight> {
  constructor(options: ServiceApplicationOptions, private readonly inspect: (actor: Principal, input: PlanPreflightInput) => Promise<PlanPreflightView>) { super(options); }
  override async execute(actor: Principal, input: PlanPreflightInput): Promise<QueryResult<PlanPreflightView>> {
    const denied = this.options.authorize(actor, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    if (actor.purpose !== ClientPurpose.Management && actor.purpose !== input.purpose)
      return { status: QueryStatus.Rejected, error: error(ApiErrorCode.PermissionDenied, "当前用途只能校验自己的执行权限。") };
    return { status: QueryStatus.Ok, data: await this.inspect(actor, input) };
  }
}
class PlanPreviewQuery extends ServiceQuery<ServiceOperation.PlanPreview> {
  override execute(principal: Principal, input: OperationInput<ServiceOperation.PlanPreview>): QueryResult<OperationOutput<ServiceOperation.PlanPreview>> {
    const invalid = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (invalid) return { status: QueryStatus.Rejected, error: invalid };
    const checked = validatePreview(input);
    if (!checked.valid) return { status: QueryStatus.Rejected, error: error(ApiErrorCode.InvalidPlan, "计划结构无效。", checked.issues) };
    try {
      const fixed = this.options.resources();
      const analysis = analyzeTaskAcceptanceResources(checked.value, fixed.snapshot, fixed.resources, createDefaultPlanLimits());
      return analysis.valid ? { status: QueryStatus.Ok, data: analysis.value.analysis }
        : { status: QueryStatus.Rejected, error: error(ApiErrorCode.InvalidPlan, "计划未通过分析。", analysis.issues) };
    } catch { return { status: QueryStatus.Rejected, error: error(ApiErrorCode.InvalidConfiguration, "固定模拟资源不可用。") }; }
  }
}
class TaskGetQuery extends ServiceQuery<ServiceOperation.TaskGet> {
  constructor(options: ServiceApplicationOptions, private readonly view: (task: SimulationTaskEntity, principal: Principal) => TaskView) { super(options); }
  override execute(principal: Principal, input: OperationInput<ServiceOperation.TaskGet>): QueryResult<OperationOutput<ServiceOperation.TaskGet>> {
    const invalid = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (invalid) return { status: QueryStatus.Rejected, error: invalid };
    const checked = validateTaskGet(input);
    if (!checked.valid) return { status: QueryStatus.Rejected, error: error(ApiErrorCode.InvalidRequest, "任务标识无效。") };
    const task = this.options.store.readTask(checked.value.task_id.toLowerCase());
    const data = task ? this.view(task, principal) : this.options.store.readPrunedTask?.(checked.value.task_id.toLowerCase());
    return data ? { status: QueryStatus.Ok, data } : { status: QueryStatus.Rejected, error: error(ApiErrorCode.NotFound, "任务不存在。") };
  }
}
class TaskLogsQuery extends ServiceQuery<ServiceOperation.TaskLogsGet> {
  override async execute(principal: Principal, input: OperationInput<ServiceOperation.TaskLogsGet>): Promise<QueryResult<OperationOutput<ServiceOperation.TaskLogsGet>>> {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const checked = validateTaskLogs(input);
    if (!checked.valid) return { status: QueryStatus.Rejected, error: error(ApiErrorCode.InvalidRequest, "任务日志查询参数无效。") };
    const task_id = checked.value.task_id.toLowerCase();
    if (!this.options.store.readTask(task_id) && !this.options.store.readPrunedTask?.(task_id)) return { status: QueryStatus.Rejected, error: error(ApiErrorCode.NotFound, "任务不存在。") };
    if (!this.options.task_logs) return { status: QueryStatus.Rejected, error: error(ApiErrorCode.StorageUnavailable, "任务日志读取尚未就绪。") };
    const result = await this.options.task_logs.read(principal, { ...checked.value, task_id });
    const changed = this.options.validateCurrentIdentity(principal) ?? this.options.authorize(principal, ServiceCapability.TaskRead);
    return changed ? { status: QueryStatus.Rejected, error: changed } : result;
  }
}
class RequestGetQuery extends ServiceQuery<ServiceOperation.RequestGet> {
  override execute(principal: Principal, input: OperationInput<ServiceOperation.RequestGet>): QueryResult<OperationOutput<ServiceOperation.RequestGet>> {
    const checked = validateRequestGet(input);
    if (!checked.valid) return { status: QueryStatus.Rejected, error: error(ApiErrorCode.InvalidRequest, "请求标识或用途无效。") };
    if (principal.purpose === ClientPurpose.Vision && checked.value.purpose !== ClientPurpose.Vision) {
      return { status: QueryStatus.Rejected, error: error(ApiErrorCode.PermissionDenied, "当前用途只能读取自己的请求。") };
    }
    const { purpose, request_id } = checked.value;
    const live = this.options.admission.get(purpose, request_id);
    const uncertainTask = live?.operation === ServiceOperation.TaskSubmit && live.status === RequestStatus.Unknown;
    const found = !live || uncertainTask ? this.options.read_task_receipt?.(purpose, request_id) ?? live : live;
    if (checked.value.purpose === ClientPurpose.Management && this.options.authorize(principal, ServiceCapability.ConfigManage) === null) {
      const recovered = this.options.calibration?.recoveredRequest?.(checked.value.request_id, found ?? undefined);
      if (recovered) return { status: QueryStatus.Ok, data: recovered };
    }
    return found ? { status: QueryStatus.Ok, data: found } : { status: QueryStatus.Rejected, error: error(ApiErrorCode.NotFound, "请求不存在。") };
  }
}
const validateDeviceList = createValidator(DeviceListInputSchema);
class DeviceListQuery extends ServiceQuery<ServiceOperation.DevicesGet> {
  constructor(options: ServiceApplicationOptions, private readonly active: () => string | null) { super(options); }
  override execute(principal: Principal, input: OperationInput<ServiceOperation.DevicesGet>): QueryResult<OperationOutput<ServiceOperation.DevicesGet>> {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    if (!validateDeviceList(input).valid) return { status: QueryStatus.Rejected, error: error(ApiErrorCode.InvalidRequest, "设备查询参数无效。") };
    const device_id = this.options.simulation_device_id;
    const device = device_id ? this.options.store.readDevice(device_id) : null;
    if (!device) return { status: QueryStatus.Ok, data: { devices: [] } };
    const active = this.active(), task = active ? this.options.store.readTask(active) : null;
    const locked = device.value.unresolved_effects.length > 0 || task?.value.pause?.locked === true;
    return { status: QueryStatus.Ok, data: { devices: [{ state: device.value, locked }] } };
  }
}
const validateVisionProjectGet = createValidator(VisionProjectGetInputSchema);
class VisionProjectQuery extends ServiceQuery<ServiceOperation.VisionProjectGet> {
  override execute(principal: Principal, input: OperationInput<ServiceOperation.VisionProjectGet>): QueryResult<OperationOutput<ServiceOperation.VisionProjectGet>> {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const checked = validateVisionProjectGet(input);
    if (!checked.valid) return { status: QueryStatus.Rejected, error: error(ApiErrorCode.InvalidRequest, "视觉项目查询参数无效。") };
    const { vision_project_id, vision_project_version } = checked.value;
    const project = this.options.resources().resources.projects.find(item => item.vision_project_id.toLowerCase() === vision_project_id.toLowerCase()
      && item.vision_project_version === vision_project_version);
    return project ? { status: QueryStatus.Ok, data: project }
      : { status: QueryStatus.Rejected, error: error(ApiErrorCode.NotFound, "视觉项目版本不存在。") };
  }
}
const validateVisionProjectInput = createValidator(VisionProjectInputSchema);
class VisionProjectPreviewQuery extends ServiceQuery<ServiceOperation.VisionProjectPreview> {
  override execute(principal: Principal, input: OperationInput<ServiceOperation.VisionProjectPreview>): QueryResult<OperationOutput<ServiceOperation.VisionProjectPreview>> {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const checked = validateVisionProjectInput(input);
    if (checked.valid && checked.value.camera_id && !this.options.cameras?.reference(checked.value.camera_id, principal.purpose)) {
      return { status: QueryStatus.Rejected, error: error(ApiErrorCode.NotFound, "当前用途无法引用该摄像头。") };
    }
    const preview = checked.valid ? previewVisionProject(checked.value, this.options.resources().resources.models, this.options.recording_defaults?.()) : checked;
    return preview.valid ? { status: QueryStatus.Ok, data: preview.value }
      : { status: QueryStatus.Rejected, error: error(ApiErrorCode.ValidationFailed, "视觉项目配置无效。", preview.issues) };
  }
}
type Queries = { readonly [K in ServiceQueryOperation]: ServiceQuery<K> };
enum ServicePreparationErrorCode {
  InvalidState = "INVALID_STATE",
  InvalidIdentity = "INVALID_IDENTITY",
  InvalidFact = "INVALID_FACT",
}
const uvApiErrors: Readonly<Record<UvTransitionErrorCode, ServicePreparationErrorCode | ApiErrorCode>> = Object.freeze({
  [UvTransitionErrorCode.InvalidState]: ServicePreparationErrorCode.InvalidState,
  [UvTransitionErrorCode.InvalidIdentity]: ServicePreparationErrorCode.InvalidIdentity,
  [UvTransitionErrorCode.InvalidFact]: ServicePreparationErrorCode.InvalidFact,
  [UvTransitionErrorCode.PreconditionFailed]: ApiErrorCode.PreconditionFailed,
});

const waterApiErrors: Readonly<Record<WaterLifecycleErrorCode, ServicePreparationErrorCode | ApiErrorCode>> = Object.freeze({
  [WaterLifecycleErrorCode.InvalidState]: ServicePreparationErrorCode.InvalidState,
  [WaterLifecycleErrorCode.InvalidIdentity]: ServicePreparationErrorCode.InvalidIdentity,
  [WaterLifecycleErrorCode.PreconditionFailed]: ApiErrorCode.PreconditionFailed,
});

const addApiErrors: Readonly<Record<AddIntakeErrorCode, ServicePreparationErrorCode | ApiErrorCode>> = Object.freeze({
  [AddIntakeErrorCode.InvalidState]: ServicePreparationErrorCode.InvalidState,
  [AddIntakeErrorCode.InvalidIdentity]: ServicePreparationErrorCode.InvalidIdentity,
  [AddIntakeErrorCode.PreconditionFailed]: ApiErrorCode.PreconditionFailed,
});

const dropwiseApiErrors: Readonly<Record<DropwiseIntakeErrorCode, ServicePreparationErrorCode | ApiErrorCode>> = Object.freeze({
  [DropwiseIntakeErrorCode.InvalidState]: ServicePreparationErrorCode.InvalidState,
  [DropwiseIntakeErrorCode.InvalidIdentity]: ServicePreparationErrorCode.InvalidIdentity,
  [DropwiseIntakeErrorCode.PreconditionFailed]: ApiErrorCode.PreconditionFailed,
});

const startupApiErrors: Readonly<Record<StartupArmErrorCode, ServicePreparationErrorCode | ApiErrorCode>> = Object.freeze({
  [StartupArmErrorCode.InvalidState]: ServicePreparationErrorCode.InvalidState,
  [StartupArmErrorCode.InvalidIdentity]: ServicePreparationErrorCode.InvalidIdentity,
  [StartupArmErrorCode.InvalidFact]: ServicePreparationErrorCode.InvalidFact,
  [StartupArmErrorCode.PreconditionFailed]: ApiErrorCode.PreconditionFailed,
});
const positionApiErrors: Readonly<Record<WaterPositionErrorCode, ServicePreparationErrorCode | ApiErrorCode>> = Object.freeze({
  [WaterPositionErrorCode.InvalidState]: ServicePreparationErrorCode.InvalidState,
  [WaterPositionErrorCode.InvalidIdentity]: ServicePreparationErrorCode.InvalidIdentity,
  [WaterPositionErrorCode.InvalidFact]: ServicePreparationErrorCode.InvalidFact,
  [WaterPositionErrorCode.PreconditionFailed]: ApiErrorCode.PreconditionFailed,
});

function preparationError(failure: unknown): ApiError {
  if (failure instanceof TaskAcceptanceError) return error(ApiErrorCode.InvalidPlan, "计划未通过准入校验。", failure.issues);
  if (failure instanceof UvTransitionError) return error(uvApiErrors[failure.code], "UV执行前置条件未满足。", failure.pause ?? null);
  if (failure instanceof WaterLifecycleError) return error(waterApiErrors[failure.code], "加水执行前提未满足。");
  if (failure instanceof AddIntakeError) return error(addApiErrors[failure.code], "添加执行前提未满足。");
  if (failure instanceof AddInspectionError) return error(ServicePreparationErrorCode.InvalidState, "添加检查输入无效。");
  if (failure instanceof DropwiseIntakeError) return error(dropwiseApiErrors[failure.code], "滴加执行前提未满足。");
  if (failure instanceof DropwiseInspectionError) return error(ServicePreparationErrorCode.InvalidState, "滴加检查输入无效。");
  if (failure instanceof StartupArmError) return error(startupApiErrors[failure.code], "启动执行前提未满足。");
  if (failure instanceof StartupInspectionError) return error(ServicePreparationErrorCode.InvalidState, "启动检查输入无效。");
  if (failure instanceof TitrationInspectionError) return error(ApiErrorCode.PreconditionFailed, "滴定执行前提未满足。");
  if (failure instanceof WaterPositionError) return error(positionApiErrors[failure.code], "定位动作执行前提未满足。");
  return error(ApiErrorCode.InvalidConfiguration, "固定模拟资源不可用。");
}

export enum ServiceBlockedCode {
  RecoveryRequired = "RECOVERY_REQUIRED",
  CommitOutcomeUnknown = "COMMIT_OUTCOME_UNKNOWN",
  AcceptNotDurable = "ACCEPT_NOT_DURABLE",
  AcceptPublicationUnavailable = "ACCEPT_PUBLICATION_UNAVAILABLE",
  DriverOutcomeUnknown = "DRIVER_OUTCOME_UNKNOWN",
  TaskNotTerminal = "TASK_NOT_TERMINAL",
}
type AcceptanceBlockedCode = ServiceBlockedCode.CommitOutcomeUnknown | ServiceBlockedCode.AcceptNotDurable
  | ServiceBlockedCode.AcceptPublicationUnavailable;
type ServiceExecutionBlockedCode = ServiceBlockedCode | ServiceTaskFailureCode;

export class ServiceApplication implements ServiceApplicationPort {
  readonly failures: RuntimeFailureLog;
  timeline(principal: Principal, cursor?: string) {
    return this.options.task_logs?.timeline?.(principal, cursor, this.options.simulation_device_id);
  }
  private readonly options: ServiceApplicationOptions;
  private tail: Promise<void> = Promise.resolve();
  private readonly serial: SerialCoordinator = { run: <T>(operation: () => T | Promise<T>): Promise<T> => {
    const result = this.tail.then(operation); this.tail = result.then(() => {}, () => {}); return result;
  } };
  private activePlan: PreparedServiceTask | null = null;
  private readonly publishedStore: SimulationBusinessPort;
  private taskInstance: Readonly<{ definition: ValidatedTaskDefinition; task: SimulationTaskEntity }> | undefined;
  get supportedActions(): readonly ActionType[] { return this.actionRegistry.supportedActions; }
  private readonly actionRegistry: ActionRegistry;
  private readonly serializedStore: SimulationBusinessPort;
  private activeTaskId: string | null;
  readonly calibration: ServiceCalibration;
  readonly holeRegistration: ServiceHoleRegistration;
  private wait: Readonly<{ task_id: string; runner: ServiceWaitRun }> | null = null;
  private deviceControlWake = new AbortController();
  private titrationControlWake = new AbortController();
  private titrationClosing: string | null = null;
  private readonly blocked = new Map<string, ServiceExecutionBlockedCode>();
  private readonly background = new Set<Promise<void>>();
  private readonly queries: Queries;
  private readonly titrationManagement: ServiceTitrationManagement;
  private readonly labExport: ServiceLabExport;
  private readonly labChanges: ServiceLabChanges;
  private readonly visionProjectCreation: ServiceVisionProjectCreation;
  private readonly reconciliationSubmission: ServiceReconciliationSubmission;

  constructor(options: ServiceApplicationOptions) {
    this.failures = options.runtime_failures ?? new RuntimeFailureLog();
    if (options.initial_active_task_id === undefined) throw new Error("必须显式提供恢复后的实验名额。");
    const store = this.publishedStore = options.store;
    this.options = { ...options, store: { readPrunedTask: id => store.readPrunedTask?.(id) ?? null, readTask: id => this.readPublishedTask(store, id), readDevice: id => store.peekDevice ? publishedEntity(store.peekDevice(id)) : store.readDevice(id),
      readInventory: id => store.peekInventory ? publishedEntity(store.peekInventory(id)) : store.readInventory(id), commit: (draft, authorizeWrite) => store.commit(draft, authorizeWrite),
      ...(store.commitFromCurrent && { commitFromCurrent: build => store.commitFromCurrent!(build) }) },
      wait_for_device_control: task => this.waitDeviceControl(task),
      device_control_signal: task => this.deviceControlSignal(task),
      next_titration_control_signal: () => (this.titrationControlWake = new AbortController()).signal };
    this.actionRegistry = new ActionRegistry(this.options);
    this.activeTaskId = options.initial_active_task_id;
    this.calibration = new ServiceCalibration(options, this.serial, () => this.activeTaskId !== null || Boolean(options.occupied_task_ids?.().length));
    this.queries = Object.freeze({
      [ServiceOperation.PlanPreflight]: new PlanPreflightQuery(this.options, (actor, input) => this.serial.run(() => {
        const context = { principal: actor, request_id: this.options.uuid(), service_instance_id: this.options.service_instance_id };
        const plan = { move_list: input.move_list, initial_volumes_ml: input.initial_volumes_ml ?? {} };
        return this.inspectPlan(context, plan, input).then(inspection => inspection.report);
      })),
      [ServiceOperation.PlanPreview]: new PlanPreviewQuery(this.options),
      [ServiceOperation.TaskGet]: new TaskGetQuery(this.options, (task, principal) => this.view(task, principal)),
      [ServiceOperation.VisionArtifactsGet]: new VisionArtifactsQuery(this.options),
      [ServiceOperation.VisionResultsGet]: new VisionResultsQuery(this.options),
      [ServiceOperation.TaskLogsGet]: new TaskLogsQuery(this.options),
      [ServiceOperation.RequestGet]: new RequestGetQuery(this.options),
      [ServiceOperation.DevicesGet]: new DeviceListQuery(this.options, () => this.activeTaskId),
      [ServiceOperation.CatalogGet]: new ServiceCatalogQuery(this.options),
      [ServiceOperation.LabImportPreview]: new LabImportPreviewQuery(this.options),
      [ServiceOperation.LabChangesPreview]: new LabChangesPreviewQuery(this.options),
      [ServiceOperation.LabLayoutGet]: new LabLayoutQuery(this.options),
      [ServiceOperation.LayoutGet]: new ServiceLayoutQuery(this.options),
      [ServiceOperation.VisionProjectsList]: new VisionProjectsListQuery(this.options),
      [ServiceOperation.VisionProjectGet]: new VisionProjectQuery(this.options),
      [ServiceOperation.VisionProjectPreview]: new VisionProjectPreviewQuery(this.options),
      [ServiceOperation.VisionModelsList]: new VisionModelsListQuery(this.options),
      [ServiceOperation.VisionModelGet]: new VisionModelGetQuery(this.options),
      [ServiceOperation.ReconciliationsList]: new ReconciliationListQuery(this.options),
      [ServiceOperation.ReconciliationGet]: new ReconciliationGetQuery(this.options),
    });
    if (this.activeTaskId !== null) this.blocked.set(this.activeTaskId, ServiceBlockedCode.RecoveryRequired);
    this.serializedStore = { commit: (draft, authorizeWrite) => this.serial.run(() => this.options.store.commit(draft, authorizeWrite)),
      commitFromCurrent: build => this.serial.run(() => this.options.store.commit(build())),
      readTask: (id) => this.options.store.readTask(id), readDevice: (id) => this.options.store.readDevice(id),
      readInventory: (id) => this.options.store.readInventory(id) };
    this.labExport = new ServiceLabExport(this.options, this.serial);
    this.labChanges = new ServiceLabChanges(this.options, this.serial, () => this.activeTaskId ? this.options.store.readTask(this.activeTaskId) : null);
    this.holeRegistration = new ServiceHoleRegistration(this.options, this.serial, this.calibration, this.labChanges);
    this.visionProjectCreation = new ServiceVisionProjectCreation(this.options, this.serial);
    this.reconciliationSubmission = new ServiceReconciliationSubmission(this.options, this.serial, resolved => {
      for (const { task_id } of resolved.tasks) this.blocked.delete(task_id);
      if (resolved.tasks.some(({ task_id }) => task_id === this.activeTaskId)) {
        this.activeTaskId = this.options.occupied_task_ids?.()[0] ?? null;
        if (this.activeTaskId !== null) this.blocked.set(this.activeTaskId, ServiceBlockedCode.RecoveryRequired);
      }
    });
    this.titrationManagement = new ServiceTitrationManagement(this.options, this.serial, this.serializedStore,
      task_id => this.activeTaskId === task_id && this.blocked.get(task_id) === ServiceTitrationTaskCode.TaskPaused,
      (task, run) => {
        const task_id = task.entity_id;
        this.blocked.delete(task_id);
        const prepared = this.activePlan;
        const resumed = async () => titrationTaskOutcome(await run());
        this.track(task_id, () => prepared && prepared.definition.task_id === task_id
          ? this.actionRegistry.drive(prepared, task, { drive: resumed }, [this.serializedStore, this.serial, runner => this.bindWaitStep(task_id, runner)])
          : resumed());
      }, task_id => this.activeTaskId === task_id && !this.blocked.has(task_id), () => this.deviceControlWake.abort());
  }
  private readPublishedTask(store: SimulationBusinessPort, id: string): SimulationTaskEntity | null {
    const entity = store.peekTask ? store.peekTask(id) : store.readTask(id);
    if (entity === null || id !== this.activeTaskId) return entity;
    const previous = this.taskInstance?.definition.task_id === id ? this.taskInstance : undefined;
    if (previous?.task.version === entity.version) return publishedEntity(previous.task);
    const captured = ValidatedTaskDefinition.capturePublished(entity, previous?.definition);
    if (!captured) throw new Error("任务发布版本与受理定义不一致。");
    this.taskInstance = captured;
    return publishedEntity(captured.task);
  }
  reviseTitrationBudget(context: RequestContext, input: TitrationBudgetManagementInput) {
    return this.titrationManagement.revise(context, input);
  }
  resumeDropwise(context: RequestContext, input: DropwiseResumeInput) {
    return this.titrationManagement.resumeDropwise(context, input);
  }
  resumeTitration(context: RequestContext, input: TitrationResumeInput) {
    return this.titrationManagement.resume(context, input);
  }
  submitReconciliation(context: RequestContext, input: ReconciliationSubmitInput) {
    return this.reconciliationSubmission.execute(context, input);
  }

  createLabExport(context: RequestContext, input: LabExportInput) { return this.labExport.create(context, input); }
  async readArtifactContent(principal: Principal, id: string, range: string | undefined, signal: AbortSignal): Promise<QueryResult<ArtifactContent>> {
    const authorize = () => this.options.validateCurrentIdentity(principal) ?? this.options.authorize(principal, ServiceCapability.TaskRead);
    const denied = authorize();
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    if (!this.options.read_artifact_content) return { status: QueryStatus.Rejected, error: error(ApiErrorCode.StorageUnavailable, "产物文件读取尚未就绪。") };
    const result = await this.options.read_artifact_content(id, range, () => !signal.aborted && authorize() === null);
    const changed = authorize();
    return changed ? { status: QueryStatus.Rejected, error: changed } : result;
  }
  readLabExport(principal: Principal, id: string) { return this.labExport.read(principal, id); }
  decodeLabWorkbook(principal: Principal, bytes: Uint8Array, audit: Pick<LabImportInput, "reason" | "authorization_source">, requestId?: string) {
    return this.labExport.decodeWorkbook(principal, bytes, audit, requestId);
  }
  commitLabImport(context: RequestContext, input: LabImportInput) { return this.labChanges.import(context, input); }
  commitLabChanges(context: RequestContext, input: LabChangesInput) { return this.labChanges.commit(context, input); }
  newVisionProjectVersion(context: RequestContext, input: VisionProjectVersionInput) {
    return this.visionProjectCreation.newVersion(context, input);
  }
  createVisionProject(context: RequestContext, input: VisionProjectCreateInput) {
    return this.visionProjectCreation.execute(context, input);
  }

  updateCamera(context: RequestContext, id: string, input: CameraSettings): Promise<AdmissionResult<CameraView>> {
    const cameras = this.options.cameras;
    if (!cameras) return Promise.resolve(rejected(error(ApiErrorCode.DeviceNotReady, "摄像头采集未配置。")));
    const camera_id = id.toLowerCase(), settings = { ...input, name: input.name.trim() };
    const authorize = (actor: Principal) => this.options.authorize(actor, ServiceCapability.ConfigManage);
    return this.options.admission.admit<CameraView>({ context, operation: CameraOperation.Settings,
      canonical_content: { camera_id, ...settings }, control_priority: false }, {
      validateCurrentIdentity: authorize,
      check: () => cameras.checkSettings(camera_id, input.expected_version),
      execute: async () => {
        const saved = await cameras.settings(camera_id, settings, () => authorize(context.principal) === null);
        return "error" in saved ? { status: RequestStatus.Failed, task_id: null, result: null, error: saved.error }
          : { status: RequestStatus.Succeeded, task_id: null, result: saved, error: null };
      },
    });
  }

  async query<K extends QueryOperation>(operation: K, principal: Principal, input: OperationInput<K>): Promise<QueryResult<OperationOutput<K>>> {
    const invalid = this.options.validateCurrentIdentity(principal);
    return invalid ? { status: QueryStatus.Rejected, error: invalid } : this.queries[operation].execute(principal, input);
  }
  submit<K extends SubmitOperation>(_operation: K, context: RequestContext, input: OperationInput<K>): Promise<AdmissionResult<OperationOutput<K>>> {
    return this.submitTask(context, input);
  }
  async drain(): Promise<void> { await Promise.all([...this.background]); }

  reloadConfig(context: RequestContext, expected_config_revision: number): Promise<AdmissionResult<ConfigReloadReceipt>> {
    const prepare = this.options.prepare_config_reload;
    if (!prepare) return Promise.resolve(rejected(error(ApiErrorCode.StorageUnavailable, "配置重载不可用。")));
    if (!Number.isSafeInteger(expected_config_revision) || expected_config_revision < 1) return Promise.resolve(rejected(error(ApiErrorCode.InvalidRequest, "预期配置版本无效。")));
    let publish: () => ConfigReloadReceipt;
    return this.serial.run(() => this.options.admission.admit<ConfigReloadReceipt>({ context, operation: ServiceCapability.ConfigManage,
      canonical_content: { expected_config_revision }, control_priority: false }, {
      validateCurrentIdentity: actor => this.options.authorize(actor, ServiceCapability.ConfigManage),
      check: async () => {
        const candidate = await prepare(expected_config_revision);
        if (typeof candidate !== "function") return candidate;
        publish = candidate;
        return null;
      },
      execute: async () => ({ status: RequestStatus.Succeeded, result: publish(), task_id: null, error: null }),
    }));
  }

  changeCredential(context: RequestContext, input: CredentialUpdate): Promise<AdmissionResult<CredentialReceipt>> {
    const store = this.options.credential_updates, checked = validateCredentialUpdate(input);
    if (!store) return Promise.resolve(rejected(error(ApiErrorCode.StorageUnavailable, "凭据管理不可用。")));
    if (!checked.valid) return Promise.resolve(rejected(error(ApiErrorCode.InvalidRequest, "凭据更新参数无效。")));
    const authorize = (actor: Principal) => this.options.authorize(actor, ServiceCapability.CredentialsManage);
    return this.serial.run(() => this.options.admission.admit<CredentialReceipt>({ context, operation: ServiceCapability.CredentialsManage,
      canonical_content: checked.value, control_priority: false }, {
      validateCurrentIdentity: authorize, check: () => store.check(checked.value),
      execute: () => store.execute(checked.value, () => authorize(context.principal) === null),
    }));
  }

  shutdownService(context: RequestContext, reason: string): Promise<AdmissionResult<ServiceShutdownAccepted>> {
    const shutdown = this.options.shutdown;
    if (!shutdown) return Promise.resolve(rejected(error(ApiErrorCode.StorageUnavailable, "无法核对停机前置状态。")));
    if (!validateShutdownReason(reason).valid) {
      return Promise.resolve(rejected(error(ApiErrorCode.InvalidRequest, "退出原因无效。")));
    }
    return this.serial.run(() => this.options.admission.admit<ServiceShutdownAccepted>({
      context, operation: ServiceCapability.ServiceShutdown, canonical_content: { reason }, control_priority: true,
    }, {
      validateCurrentIdentity: principal => principal.purpose === ClientPurpose.Management ? this.options.validateCurrentIdentity(principal)
        : error(ApiErrorCode.PermissionDenied, "当前用途不能请求停机。"),
      check: () => this.activeTaskId !== null
        ? error(ApiErrorCode.ExperimentBusy, "当前实验仍占用名额。", { task_id: this.activeTaskId }) : shutdown.check(),
      execute: async () => {
        shutdown.closeAdmission();
        return { status: RequestStatus.Succeeded, task_id: null, result: { status: RequestStatus.Accepted }, error: null };
      },
    }));
  }

  controlTask(operation: TaskControlOperation, context: RequestContext, input: TaskControlInput): Promise<AdmissionResult<TaskControlView>> {
    const checked = validateWaitControl(input);
    if (!checked.valid || !validateWaitOperation(operation).valid) return Promise.resolve(rejected(error(ApiErrorCode.InvalidRequest, "任务管理请求无效。")));
    const task_id = checked.value.task_id.toLowerCase(), normalized = { ...checked.value, task_id };
    let prepared: (() => Promise<SimulationTaskEntity | null>) | null = null;
    return this.serial.run(() => this.options.admission.admit<TaskControlView>({ context, operation, canonical_content: normalized, control_priority: true }, {
      validateCurrentIdentity: principal => this.options.authorize(principal, ServiceCapability.TaskManage) ?? this.options.validateCurrentIdentity(principal),
      check: () => {
        const task = this.options.store.readTask(task_id);
        if (task === null) return error(ApiErrorCode.TaskNotFound, "任务不存在。");
        if (this.activeTaskId !== task_id || !this.taskControlAvailable(task, operation)) return error(ApiErrorCode.TaskStateConflict, "当前任务不接受控制请求。");
        if (operation === TaskCommitOperation.Resume) {
          const geometry = resumeGeometryIssue(task);
          if (geometry) return geometry;
        }
        if (!this.options.storage().writable) return error(ApiErrorCode.StorageUnavailable, "权威存储当前不可写。");
        try {
          const authority = { operation_id: this.options.uuid(), purpose: context.principal.purpose, session_id: context.principal.session_id,
            request_id: context.request_id.toLowerCase() };
          prepared = this.prepareControl(task, operation, normalized, authority);
          return prepared === null ? error(ApiErrorCode.TaskStateConflict, "当前步骤不接受控制请求。") : null;
        } catch (cause) {
          const version = cause instanceof LocalTaskTransitionError && cause.code === LocalTaskTransitionErrorCode.VersionConflict;
          return error(version ? ApiErrorCode.TaskVersionConflict : ApiErrorCode.TaskStateConflict, "任务版本或状态已变化。", { task_version: task.value.task_version });
        }
      },
      execute: async () => {
        if (!prepared) throw new Error("任务管理候选缺失。");
        const published = await prepared();
        if (published === null) return { status: RequestStatus.Unknown, task_id, result: null,
          error: error(ApiErrorCode.StorageUnavailable, "任务管理结果尚未确认。") };
        const { task_version, plan_revision, progress_seq, status } = published.value;
        if (terminal(published) && this.activeTaskId === task_id && this.titrationClosing !== task_id) {
          this.activeTaskId = null;
          this.blocked.delete(task_id);
        }
        return { status: RequestStatus.Succeeded, task_id, result: { task_id, task_version, plan_revision, progress_seq, status }, error: null };
      },
    }));
  }

  private deviceControlSignal(task: SimulationTaskEntity): AbortSignal {
    if (this.options.store.readTask(task.entity_id)?.version !== task.version) return AbortSignal.abort();
    if (this.deviceControlWake.signal.aborted) this.deviceControlWake = new AbortController();
    const { signal } = this.deviceControlWake, shutdown = this.options.shutdown_signal;
    return shutdown ? AbortSignal.any([signal, shutdown]) : signal;
  }
  private async waitDeviceControl(task: SimulationTaskEntity): Promise<void> {
    const wake = this.deviceControlSignal(task);
    if (!wake.aborted) await new Promise<void>(resolve => wake.addEventListener("abort", () => resolve(), { once: true }));
  }

  private taskControlAvailable(task: SimulationTaskEntity, kind: TaskControlOperation): boolean {
    const blocked = this.blocked.get(task.entity_id);
    if (blocked === undefined) return true;
    return kind === TaskCommitOperation.Cancel && blocked === ServiceTitrationTaskCode.TaskPaused
      && task.value.progress?.action === ActionType.Titrate;
  }
  private prepareControl(task: SimulationTaskEntity, kind: TaskControlOperation, input: TaskControlInput,
    correlation: Correlation & { operation_id: string }, nextId = this.options.uuid): (() => Promise<SimulationTaskEntity | null>) | null {
    const wait = this.wait;
    if (wait?.task_id === task.entity_id && wait.runner.manages(task)) {
      const request = wait.runner.prepare(kind, input, { ...correlation, task_id: task.entity_id, action_id: task.value.action_ids[task.value.action_index]! }, nextId);
      return async () => {
        const result = await wait.runner.control(request);
        if (result.status === LocalTaskRunStatus.Blocked) this.blocked.set(task.entity_id, result.code);
        return result.status === LocalTaskRunStatus.Published ? result.task : null;
      };
    }
    const action = task.value.plan.move_list[task.value.action_index]?.action;
    if (action === ActionType.Uv) return this.prepareUvControl(task, kind, input.expected_task_version, correlation, nextId);
    if (hasDeviceBoundaryControl(action)) return this.prepareDeviceBoundaryControl(action, task, kind, input.expected_task_version, correlation, nextId);
    return action === ActionType.Titrate ? this.prepareTitrationControl(task, kind, input.expected_task_version, correlation, nextId) : null;
  }
  private prepareDeviceBoundaryControl(action: keyof typeof deviceBoundaryControls, task: SimulationTaskEntity, kind: TaskControlOperation,
    expected_task_version: number, correlation: Correlation & { operation_id: string }, nextId: () => string) {
    if (kind === TaskCommitOperation.Resume && !boundaryResumeReady(task, () => this.options.context(task).device.value)) return null;
    const boundary = deviceBoundaryControls[action], unit = boundary.unit(task);
    if (unit ? !this.options.hasTaskUnitRegistration?.(task)
      : !boundary.paused(task) && !("idle" in boundary && boundary.idle(task))) return null;
    const operation = kind === TaskCommitOperation.Pause ? { kind, expected_task_version, pause_id: nextId() } : { kind, expected_task_version };
    const draft = boundary.prepare(task, operation, { correlation, commit_id: nextId(), now_ms: this.options.clock.now() });
    return async () => {
      const current = await this.publishControl(draft);
      if (current) this.deviceControlWake.abort();
      return current;
    };
  }
  private prepareTitrationControl(task: SimulationTaskEntity, kind: TaskControlOperation,
    expected_task_version: number, correlation: Correlation & { operation_id: string }, nextId: () => string) {
    const identity = { correlation, commit_id: nextId(), now_ms: this.options.clock.now() };
    const operation = kind === TaskCommitOperation.Pause ? { kind, expected_task_version, pause_id: nextId() } : { kind, expected_task_version };
    const transferControl = titrationTransferControl(task);
    if (transferControl) {
      if (task.value.inflight_unit !== null && !this.options.hasTaskUnitRegistration?.(task)) return null;
      const draft = transferControl(task, operation, identity);
      return async () => {
        const current = await this.publishControl(draft);
        if (current) this.deviceControlWake.abort();
        return current;
      };
    }
    if (kind === TaskCommitOperation.Resume) return null;
    if (titrationActiveSegment(task)) {
      if (!this.options.hasTaskUnitRegistration?.(task)) return null;
      const draft = prepareTitrationSegmentControl(task, operation, identity);
      return () => this.publishControl(draft);
    }
    if (idleTitrationWindow(task)) {
      const windowOperation = operation.kind === TaskCommitOperation.Pause ? operation : { kind: TaskCommitOperation.Cancel as const, expected_task_version };
      const draft = prepareTitrationWindowControl(task, windowOperation, identity);
      return async () => {
        const current = await this.publishControl(draft);
        if (current) {
          this.titrationClosing = task.entity_id;
          this.titrationControlWake.abort();
        }
        return current;
      };
    }
    if (kind !== TaskCommitOperation.Cancel) return null;
    const draft = cancelPausedTitration(task, expected_task_version, identity);
    return () => this.publishControl(draft);
  }
  private prepareUvControl(task: SimulationTaskEntity, kind: TaskControlOperation, expected_task_version: number,
    correlation: Correlation & { operation_id: string }, nextId: () => string): (() => Promise<SimulationTaskEntity | null>) | null {
    if (uvActiveUnit(task.value) !== null && !this.options.hasTaskUnitRegistration?.(task)) return null;
    const identity = { correlation, commit_id: nextId(), now_ms: this.options.clock.now() };
    const operation = kind === TaskCommitOperation.Pause ? { kind, expected_task_version, pause_id: nextId() } : { kind, expected_task_version };
    const draft = prepareUvTaskControl(task, operation, identity);
    return () => this.publishControl(draft);
  }
  private async publishControl(draft: Extract<TaskBusinessDraft, { event_type: JournalEventType.TaskControlCommitted }>): Promise<SimulationTaskEntity | null> {
    const { entity_id, replacement } = draft.changes[0];
    try {
      const result = await this.options.store.commit(draft), current = this.options.store.readTask(entity_id);
      if (result.status === WriteStatus.Durable && current && sameValue(current, replacement)) return current;
      if (result.status === WriteStatus.Rejected) return null;
    } catch {}
    this.blocked.set(entity_id, ServiceBlockedCode.CommitOutcomeUnknown);
    return null;
  }

  private async submitTask(context: RequestContext, input: TaskSubmitInput): Promise<AdmissionResult<TaskAcceptedView>> {
    const invalid = this.options.authorize(context.principal, ServiceCapability.TaskManage) ?? this.options.validateCurrentIdentity(context.principal);
    if (invalid) return rejected(invalid);
    if (context.service_instance_id.toLowerCase() !== this.options.service_instance_id.toLowerCase()) return rejected(error(ApiErrorCode.InstanceMismatch, "请求关联的服务实例已变化。"));
    const prior = this.options.read_task_receipt?.(context.principal.purpose, context.request_id);
    if (prior && prior.service_instance_id !== this.options.service_instance_id)
      return rejected(error(ApiErrorCode.RequestConflict, "原服务实例已受理该任务请求，请按原请求号查询。", { service_instance_id: prior.service_instance_id, task_id: prior.task_id }));
    const checked = validateSubmit(input);
    if (!checked.valid) return rejected(error(ApiErrorCode.InvalidRequest, "提交结构无效。", checked.issues));
    const mock = checked.value.mock ?? true;
    const submitted_plan: Plan = { move_list: checked.value.move_list,
      ...(checked.value.initial_volumes_ml === undefined ? {} : { initial_volumes_ml: checked.value.initial_volumes_ml }) };
    const fixed_plan = fillPlanDefaults(submitted_plan);
    let prepared: PreparedServiceTask | null = null, launch: PreparedServiceTask | null = null;
    const result = await this.serial.run(() => this.options.admission.admit<TaskAcceptedView>({ context, operation: ServiceOperation.TaskSubmit,
      canonical_content: { ...fixed_plan, revision: checked.value.revision ?? 1, mock, confirm: true }, control_priority: false }, {
      validateCurrentIdentity: (principal) => this.options.authorize(principal, ServiceCapability.TaskManage) ?? this.options.validateCurrentIdentity(principal)
        ?? this.checkFieldSubmit(principal, mock),
      check: async () => {
        let readbackFailure: PreflightIssue | undefined;
        if (!mock && this.options.prepare_field_admission && requiredActionResources(fixed_plan.move_list).includes(DeviceResource.Syringe)) {
          try { await this.options.prepare_field_admission(fixed_plan); }
          catch (failure) { readbackFailure = preflightIssue(ApiErrorCode.DeviceNotReady, "SYRINGE/readback",
            preparationError(failure).message, PreflightPage.Calibration, "在校准页重读注射泵位置、停稳状态及阀位后复检。"); }
        }
        const inspected = await this.inspectPlan(context, submitted_plan, { revision: checked.value.revision ?? 1, mock,
          purpose: context.principal.purpose === ClientPurpose.Management ? ClientPurpose.Management : ClientPurpose.Mcp }, false, readbackFailure);
        if (!inspected.report.ready) {
          const { issues } = inspected.report;
          return { code: inspected.errorCode, message: issues[0]!.message, details: { ...inspected.report, missing: issues.map(i => i.resource), ...(this.activeTaskId && { task_id: this.activeTaskId }) } };
        }
        prepared = inspected.prepared;
        return null;
      },
      execute: async (): Promise<AdmissionExecution<TaskAcceptedView>> => {
        if (prepared === null) throw new Error("受理候选缺失。");
        const task = prepared.draft.changes[0].replacement, task_id = task.entity_id, gate = this.options.storage();
        this.activeTaskId = task_id;
        let committed;
        try { committed = await this.options.store.commit(prepared.draft); }
        catch { return this.unknownAcceptance(task_id, ServiceBlockedCode.CommitOutcomeUnknown); }
        if (committed.status !== WriteStatus.Durable && committed.status !== WriteStatus.AlreadyCommitted) return this.unknownAcceptance(task_id, ServiceBlockedCode.AcceptNotDurable);
        const after = this.options.storage(), persisted = this.publishedStore.peekTask ? this.publishedStore.peekTask(task_id) : this.publishedStore.readTask(task_id);
        if (!after.writable || after.storage_epoch !== gate.storage_epoch || committed.receipt.storage_epoch !== gate.storage_epoch
          || (committed.status === WriteStatus.AlreadyCommitted && committed.commit_id !== prepared.draft.commit_id)
          || persisted?.version !== 1 || persisted.value.status !== TaskStatus.Accepted) return this.unknownAcceptance(task_id, ServiceBlockedCode.AcceptPublicationUnavailable);
        this.taskInstance = { definition: prepared.definition, task: prepared.draft.changes[0].replacement };
        if (prepared.wait) this.wait = { task_id, runner: prepared.wait };
        launch = prepared;
        return { status: RequestStatus.Succeeded, task_id, result: { task_id, mock, status: TaskStatus.Accepted, task_version: 1,
          plan_revision: 1, progress_seq: 0, created_at: persisted.value.created_at }, error: null };
      },
    }));
    if (launch !== null) this.start(launch);
    if (result.status === AdmissionStatus.Rejected && !result.error.details
      && (result.error.code === ApiErrorCode.PermissionDenied || result.error.code === ApiErrorCode.ResourceLimit)) {
      const issues = this.admissionIssues(context.principal, fixed_plan, context.principal.purpose, mock)
        .filter(issue => issue.code === result.error.code);
      if (issues.length) return rejected({ ...result.error, details: { issues, missing: issues.map(issue => issue.resource) } });
    }
    return result;
  }
  private executionPlan(plan: Plan, snapshot: SimulationSnapshot): Plan {
    const id = this.options.simulation_device_id;
    const current = id && plan.move_list.some(action => action.action === ActionType.Water)
      ? this.options.store.readDevice(id) : null;
    return planWaterPreClean(plan, snapshot, current?.value);
  }
  private async inspectPlan(context: RequestContext, plan: Plan, target: Pick<PlanPreflightInput, "revision" | "mock" | "purpose">,
    allowEmptyReadback = true, readbackFailure?: PreflightIssue) {
    const issues: PreflightIssue[] = [];
    if (readbackFailure) issues.push(readbackFailure);
    const { purpose, mock, revision } = target;
    let prepared: PreparedServiceTask | null = null;
    let primary: ApiErrorCode | undefined;
    let sourceBudgets: PlanPreflightView["source_budgets"];
    let positionPreview: PlanPreflightView["position_preview"];
    try {
      const bindings = this.options.resources();
      const execution = this.executionPlan(plan, bindings.snapshot);
      const fixed = fillPlanDefaults(execution);
      issues.push(...this.admissionIssues(context.principal, fixed, purpose, mock));
      const { issues: resources, budgets, positions } = inspectPlanResources(this.options, fixed, bindings, !mock);
      sourceBudgets = budgets;
      positionPreview = positions;
      const vision = await this.visionIssues(fixed, bindings.resources, mock);
      resources.push(...vision);
      if (!mock) resources.push(...fieldIssues(this.options.field_admission?.(fixed, allowEmptyReadback) ?? []));
      if (!issues.length && !resources.length) prepared = this.actionRegistry.prepare(context, plan, bindings, execution);
      primary = issues[0]?.code ?? (resources.some(i => i.code === ApiErrorCode.InvalidPlan) ? ApiErrorCode.InvalidPlan : resources[0]?.code);
      issues.push(...resources);
    } catch (failure) {
      const e = preparationError(failure);
      issues.push(preflightIssue(Object.values(ApiErrorCode).find(value => value === e.code) ?? ApiErrorCode.PreconditionFailed, "execution", e.message, PreflightPage.Calibration));
    }
    const distinct = [...new Map(issues.map(i => [i.id, i])).values()];
    const report: PlanPreflightView = { purpose, mock, revision, ready: distinct.length === 0, issues: distinct,
      ...(sourceBudgets && { source_budgets: sourceBudgets }),
      ...(positionPreview && { position_preview: positionPreview }),
      service_instance_id: this.options.service_instance_id, checked_at: new Date(this.options.clock.now()).toISOString() };
    return { report, prepared, errorCode: primary ?? distinct[0]?.code ?? ApiErrorCode.PreconditionFailed };
  }
  private admissionIssues(principal: Principal, fixed: FixedPlan, purpose: ClientPurpose, mock: boolean) {
    const issues: PreflightIssue[] = [];
    const denied = this.checkFieldSubmit({ ...principal, purpose }, mock);
    if (mock !== !this.options.field_admission) issues.push(preflightIssue(ApiErrorCode.UnsupportedMode, "mode", "所选执行模式与服务实例不同。", PreflightPage.Plans, "选择连接实例对应的执行模式。"));
    if (this.options.purpose_can_submit?.(purpose) === false) issues.push(preflightIssue(ApiErrorCode.PermissionDenied, "credential/" + purpose,
      "当前运行目录没有有效的所选用途凭据。", PreflightPage.Issues,
      "请管理员核对本运行目录的用途及凭据版本，按 credentials rotate --help 恢复该用途的有效凭据，再重新连接。", PreflightRole.Administrator));
    if (denied) issues.push(preflightIssue(ApiErrorCode.PermissionDenied, "permission/" + purpose, denied.message, PreflightPage.Issues,
      "请管理员在 config/service.json 启用 access.mcp_field_submit_enabled，然后在工作台重载配置。", PreflightRole.Administrator));
    if (this.options.admission.available?.(false) === false) issues.push(preflightIssue(ApiErrorCode.ResourceLimit, "requests", "服务的普通请求登记名额已满。", PreflightPage.Issues, "等待在途请求结束并复检，或由管理员核对容量配置。"));
    if (fixed.move_list.some(a => a.action !== ActionType.Wait && a.action !== ActionType.Start) && this.options.device_available?.() === false)
      issues.push(fieldIssue("device"));
    if (!this.actionRegistry.supports(fixed)) issues.push(preflightIssue(ApiErrorCode.UnsupportedAction, "actions", "实例缺少本计划使用的动作执行器。", PreflightPage.Plans));
    if (!this.options.storage().writable) issues.push(preflightIssue(ApiErrorCode.StorageUnavailable, "storage", "服务当前无法提交业务记录。", PreflightPage.Issues,
      "打开存储诊断，核对故障阶段、最后落盘记录和未落盘条数。处理运行目录的存储故障后复检。", PreflightRole.Administrator));
    if (this.activeTaskId) issues.push(preflightIssue(ApiErrorCode.ExperimentBusy, this.activeTaskId, "另一任务占用实验名额。", PreflightPage.Issues, "查看占用任务，等待完成或按原任务处置后复检。"));
    return issues;
  }
  private async visionIssues(plan: FixedPlan, resources: TaskAcceptanceResources, mock: boolean) {
    const issues: PreflightIssue[] = [], cameras = new Set<string>();
    const titrations = plan.move_list.filter(action => action.action === ActionType.Titrate);
    if (!titrations.length) return issues;
    if (await this.options.vision_available?.(mock) === false) issues.push(preflightIssue(ApiErrorCode.DeviceNotReady, "vision",
      "视觉客户端未连接，也没有可启动的视觉程序。", PreflightPage.Issues, "打开视觉程序配置状态，核对 config/service.json 的 vision.executable 和工作目录，或连接视觉客户端后复检。"));
    for (const action of titrations) {
      const project = resources.projects.find(p => p.vision_project_id === action.vision_project_id && p.vision_project_version === action.vision_project_version);
      if (project?.content.camera_id) cameras.add(project.content.camera_id);
    }
    for (const camera of cameras) if ((!mock || this.options.cameras) && !await this.options.cameras?.availableForVision(camera))
      issues.push(preflightIssue(ApiErrorCode.DeviceNotReady, camera, "计划指定的摄像头不可用或已占用。", PreflightPage.Cameras));
    return issues;
  }
  private checkFieldSubmit(principal: Principal, mock: boolean): ApiError | null {
    if (mock || principal.purpose === ClientPurpose.Management) return null;
    if (principal.purpose === ClientPurpose.Mcp && this.options.mcp_field_submit_enabled?.()) return null;
    return error(ApiErrorCode.PermissionDenied, "当前用途未开放现场计划提交。");
  }
  private unknownAcceptance(task_id: string, code: AcceptanceBlockedCode): AdmissionExecution<TaskAcceptedView> {
    this.blocked.set(task_id, code);
    return { status: RequestStatus.Unknown, task_id, result: null, error: error(ApiErrorCode.StorageUnavailable, "任务创建结果尚未确认。") };
  }
  private start(prepared: PreparedServiceTask): void {
    const task_id = prepared.draft.changes[0].entity_id;
    this.activePlan = prepared;
    this.track(task_id, () => prepared.drive(this.serializedStore, this.serial, runner => this.bindWaitStep(task_id, runner)));
  }
  private bindWaitStep(task_id: string, runner: ServiceWaitRun | null): void {
    if (runner !== null && this.activeTaskId === task_id) this.wait = { task_id, runner };
    else if (this.wait?.task_id === task_id) this.wait = null;
  }
  private track(task_id: string, drive: () => Promise<ServiceTaskFailureCode | null>): void {
    const record = (cause: unknown) => {
      this.failures.record({ kind: RuntimeFailureKind.TaskDriver, task_id }, technicalFailureCode(cause));
      return ServiceBlockedCode.DriverOutcomeUnknown;
    };
    const pending = Promise.resolve().then(drive).catch(record).then((code) => this.serial.run(() => {
      const task = this.options.store.readTask(task_id);
      if (this.wait?.task_id === task_id) this.wait = null;
      const closedWindow = this.titrationClosing === task_id;
      if (closedWindow) this.titrationClosing = null;
      if ((code === null || closedWindow) && task && terminal(task)) { if (this.activeTaskId === task_id) { this.activeTaskId = null; this.activePlan = null; } this.blocked.delete(task_id); }
      else if (code !== null || task?.value.status !== TaskStatus.Paused) this.blocked.set(task_id, code ?? ServiceBlockedCode.TaskNotTerminal);
    })).catch(cause => { this.blocked.set(task_id, record(cause)); });
    this.background.add(pending);
    void pending.then(() => this.background.delete(pending));
  }
  private mayReconcile(task: SimulationTaskEntity, principal: Principal): boolean {
    const { task_id, pause, status } = task.value;
    return Boolean((pause?.locked || status === TaskStatus.Interrupted) && this.options.reconciliation_writable?.()
      && !this.options.authorize(principal, ServiceCapability.ReconciliationSubmit)
      && this.options.reconciliation?.()?.tasks.some(entry => entry.task_id === task_id));
  }
  private mayManage(task_id: string, principal: Principal): boolean {
    return this.activeTaskId === task_id && this.options.storage().writable && principal.purpose !== ClientPurpose.Vision
      && !this.options.authorize(principal, ServiceCapability.TaskManage);
  }
  private allowedOperations(task: SimulationTaskEntity, principal: Principal): TaskAllowedOperation[] {
    const operations: TaskAllowedOperation[] = this.mayReconcile(task, principal) ? [TaskAllowedOperation.Reconcile] : [];
    if (!this.mayManage(task.entity_id, principal)) return operations;
    operations.push(...this.availableControls(task, principal));
    if (!this.blocked.has(task.entity_id) && dropwiseResiduePause(task) && dropwiseDispositionAvailable(task, this.options.context(task).device)) operations.push(TaskAllowedOperation.Resume);
    const titration = this.availableTitrationControl(task);
    if (titration && !operations.includes(titration)) operations.push(titration);
    return operations;
  }
  private availableControls(task: SimulationTaskEntity, principal: Principal): TaskAllowedOperation[] {
    const { task_id, task_version } = task.value;
    const operations: TaskAllowedOperation[] = [];
    let previewSequence = 0;
    const previewId = () => `00000000-0000-4000-8000-${(++previewSequence).toString(16).padStart(12, "0")}`;
    const correlation = { operation_id: previewId(), request_id: previewId(), purpose: principal.purpose, session_id: principal.session_id };
    const input = { task_id, expected_task_version: task_version };
    for (const [kind, operation] of taskOperationViews) {
      if (!this.taskControlAvailable(task, kind)) continue;
      try { if (this.prepareControl(task, kind, input, correlation, previewId)) operations.push(operation); }
      catch { /* The current state cannot prepare this control. */ }
    }
    return operations;
  }
  private availableTitrationControl(task: SimulationTaskEntity): TaskAllowedOperation | null {
    const { task_id, pause, progress, cancel_intent, inflight_unit } = task.value;
    if (this.blocked.get(task_id) !== ServiceTitrationTaskCode.TaskPaused || progress?.action !== ActionType.Titrate
      || !pause || pause.locked || cancel_intent || inflight_unit !== null) return null;
    try {
      const device = this.options.context(task).device;
      if (pause.allowed_operations.includes(TaskAllowedOperation.ReviseBudget) && device.value.unresolved_effects.length === 0) return TaskAllowedOperation.ReviseBudget;
      if (this.options.titration_factory) {
        if (residueDispositionAvailable(task, device)) return TaskAllowedOperation.Resume;
        if (!pausedForTitrationReadiness(task)) titrationResumeState({ task, device });
        return TaskAllowedOperation.Resume;
      }
    } catch { return null; }
    return null;
  }
  private view(entity: SimulationTaskEntity, principal: Principal): TaskView {
    const task = entity.value;
    const failure = this.failures.read({ kind: RuntimeFailureKind.TaskDriver, task_id: entity.entity_id });
    return { schema_version: task.schema_version, task_id: task.task_id, mock: task.mock, status: task.status,
      task_version: task.task_version, plan_revision: task.plan_revision, progress_seq: task.progress_seq, action_index: task.action_index,
      progress: task.progress, pause: task.pause, budgets: task.budgets, inflight_unit: task.inflight_unit,
      created_at: task.created_at, updated_at: task.updated_at, started_at: task.started_at, finished_at: task.finished_at,
      allowed_operations: this.allowedOperations(entity, principal), execution_blocked: this.blocked.get(entity.entity_id) ?? null,
      ...(failure?.kind === RuntimeFailureKind.TaskDriver && { execution_failure: failure }) };
  }
}
