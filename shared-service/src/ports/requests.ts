import type { ApiError, Principal, RequestContext } from "../../../contracts/src/runtime.js";
import type { OperationInput, OperationOutput, QueryOperation, QueryResult, SubmitOperation } from "../../../contracts/src/service-requests.js";
import type { AdmissionResult } from "./admission.js";
import type { ReconciliationSubmitted, ReconciliationSubmitInput } from "../../../contracts/src/reconciliation-submit.js";
import type { LabExportInput, LabExportReceipt } from "../../../contracts/src/lab-data-export.js";
import type { LabWorkbookAudit, LabImportInput, LabImportReceipt } from "../../../contracts/src/lab-data-import.js";
import type { LabChangesInput, LabChangesPreview } from "../../../contracts/src/lab-data-changes.js";
import type { VisionProjectVersionInput, VisionProjectSaved, VisionProjectCreateInput, VisionProjectCreated } from "../../../contracts/src/vision-project-create.js";
import type { DropwiseResumeInput, TitrationBudgetManagementInput, TitrationResumeInput } from "../../../contracts/src/titration-management.js";
import type { TaskControlInput, TaskControlOperation, TaskControlView } from "../../../contracts/src/task-control.js";

import type { ConfigReloadReceipt } from "../../../contracts/src/service-config.js";
import type { CredentialUpdate, CredentialReceipt } from "../../../contracts/src/credential-update.js";
import type { ServiceShutdownAccepted } from "../../../contracts/src/service-shutdown.js";
import type { CameraSettings, CameraView } from "../../../contracts/src/usb-camera.js";
import type { CalibrationSettings, CalibrationMove, CalibrationMoveReceipt, CalibrationPublish, CalibrationSave, CalibrationReconnect, CalibrationReconnectReceipt, WorkbenchCalibrationView } from "../../../contracts/src/workbench-calibration.js";
import type { DispositionInput, FieldDispositionView } from "../../../contracts/src/calibration-disposition.js";
import type { CalibrationAxis } from "../../../contracts/src/calibration-fit.js";
import type { HoleCapture } from "../../../contracts/src/layout-fixtures.js";
import type { HoleCaptureInput, HolePlan, HolePlanConfirm, HolePlanInput } from "../../../contracts/src/hole-registration.js";

export type ArtifactContent = { status: 416; size: number } | { status: 200 | 206; size: number; start: number; end: number;
  media: string; filename: string; body: AsyncIterable<Uint8Array> };
export type ReadArtifactContent = (id: string, range: string | undefined, current: () => boolean) => Promise<QueryResult<ArtifactContent>>;
export type LabExportFile = { receipt: LabExportReceipt; bytes: Uint8Array };
export type NormalizedWorkbook = { input: LabImportInput; locate(error: ApiError): ApiError };
export interface ServiceApplicationPort {
  timeline?(principal: Principal, cursor?: string): Promise<QueryResult<import("../../../contracts/src/diagnostic-timeline.js").DiagnosticTimelinePage>> | undefined;
  readonly calibration?: {
    readDisposition?(principal: Principal): QueryResult<FieldDispositionView | null>;
    read(principal: Principal): QueryResult<WorkbenchCalibrationView>;
    readBoard(principal: Principal): Promise<QueryResult<WorkbenchCalibrationView>>;
    captureHole(context: RequestContext, input: HoleCaptureInput): Promise<AdmissionResult<HoleCapture>>;
    save(context: RequestContext, input: CalibrationSave): Promise<AdmissionResult<WorkbenchCalibrationView["axes"][CalibrationAxis]>>;
    publish(context: RequestContext, input: CalibrationPublish): Promise<AdmissionResult<WorkbenchCalibrationView["axes"][CalibrationAxis]>>;
    settings(context: RequestContext, input: CalibrationSettings): Promise<AdmissionResult<WorkbenchCalibrationView["geometry"]>>;
    move(context: RequestContext, input: CalibrationMove): Promise<AdmissionResult<CalibrationMoveReceipt>>;
    disposition?(context: RequestContext, input: DispositionInput): Promise<AdmissionResult<FieldDispositionView>>;
    reconnect?(context: RequestContext, input: CalibrationReconnect): Promise<AdmissionResult<CalibrationReconnectReceipt>>;
  };
  readonly holeRegistration?: {
    preview(principal: Principal, input: HolePlanInput): Promise<QueryResult<HolePlan>>;
    commit(context: RequestContext, input: HolePlanConfirm): Promise<AdmissionResult<LabChangesPreview>>;
  };
  reloadConfig?(context: RequestContext, expected_config_revision: number): Promise<AdmissionResult<ConfigReloadReceipt>>;
  updateCamera?(context: RequestContext, camera_id: string, settings: CameraSettings): Promise<AdmissionResult<CameraView>>;
  changeCredential?(context: RequestContext, input: CredentialUpdate): Promise<AdmissionResult<CredentialReceipt>>;
  shutdownService?(context: RequestContext, reason: string): Promise<AdmissionResult<ServiceShutdownAccepted>>;
  submitReconciliation?(context: RequestContext, input: ReconciliationSubmitInput): Promise<AdmissionResult<ReconciliationSubmitted>>;
  createLabExport?(context: RequestContext, input: LabExportInput): Promise<AdmissionResult<LabExportReceipt>>;
  readArtifactContent?(principal: Principal, id: string, range: string | undefined, signal: AbortSignal): Promise<QueryResult<ArtifactContent>>;
  readLabExport?(principal: Principal, id: string): Promise<QueryResult<LabExportFile>>;
  decodeLabWorkbook?(principal: Principal, bytes: Uint8Array, audit: LabWorkbookAudit, requestId?: string): Promise<QueryResult<NormalizedWorkbook>>;
  commitLabImport?(context: RequestContext, input: LabImportInput): Promise<AdmissionResult<LabImportReceipt>>;
  commitLabChanges?(context: RequestContext, input: LabChangesInput): Promise<AdmissionResult<LabChangesPreview>>;
  newVisionProjectVersion?(context: RequestContext, input: VisionProjectVersionInput): Promise<AdmissionResult<VisionProjectSaved>>;
  createVisionProject?(context: RequestContext, input: VisionProjectCreateInput): Promise<AdmissionResult<VisionProjectCreated>>;
  reviseTitrationBudget?(context: RequestContext, input: TitrationBudgetManagementInput): Promise<AdmissionResult<TaskControlView>>;
  resumeDropwise?(context: RequestContext, input: DropwiseResumeInput): Promise<AdmissionResult<TaskControlView>>;
  resumeTitration?(context: RequestContext, input: TitrationResumeInput): Promise<AdmissionResult<TaskControlView>>;
  controlTask?(operation: TaskControlOperation, context: RequestContext, input: TaskControlInput): Promise<AdmissionResult<TaskControlView>>;
  submit<K extends SubmitOperation>(operation: K, context: RequestContext, input: OperationInput<K>): Promise<AdmissionResult<OperationOutput<K>>>;
  query<K extends QueryOperation>(operation: K, principal: Principal, input: OperationInput<K>): Promise<QueryResult<OperationOutput<K>>>;
}
