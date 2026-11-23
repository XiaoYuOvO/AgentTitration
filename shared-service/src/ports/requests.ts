import type { Principal, RequestContext } from "../../../contracts/src/runtime.js";
import type { OperationInput, OperationOutput, QueryOperation, QueryResult, SubmitOperation } from "../../../contracts/src/service-requests.js";
import type { AdmissionResult } from "./admission.js";
import type { ReconciliationSubmitted, ReconciliationSubmitInput } from "../../../contracts/src/reconciliation-submit.js";
import type { LabExportInput, LabExportReceipt } from "../../../contracts/src/lab-data-export.js";
import type { LabImportInput, LabImportReceipt } from "../../../contracts/src/lab-data-import.js";
import type { LabChangesInput, LabChangesPreview } from "../../../contracts/src/lab-data-changes.js";
import type { VisionProjectCreateInput, VisionProjectCreated } from "../../../contracts/src/vision-project-create.js";
import type { DropwiseResumeInput, TitrationBudgetManagementInput, TitrationResumeInput } from "../../../contracts/src/titration-management.js";
import type { TaskControlInput, TaskControlOperation, TaskControlView } from "../../../contracts/src/task-control.js";

import type { ServiceShutdownAccepted } from "../../../contracts/src/service-shutdown.js";

export type LabExportFile = { receipt: LabExportReceipt; bytes: Uint8Array };
export interface ServiceApplicationPort {
  shutdownService?(context: RequestContext, reason: string): Promise<AdmissionResult<ServiceShutdownAccepted>>;
  submitReconciliation?(context: RequestContext, input: ReconciliationSubmitInput): Promise<AdmissionResult<ReconciliationSubmitted>>;
  createLabExport?(context: RequestContext, input: LabExportInput): Promise<AdmissionResult<LabExportReceipt>>;
  readLabExport?(principal: Principal, id: string): Promise<QueryResult<LabExportFile>>;
  commitLabImport?(context: RequestContext, input: LabImportInput): Promise<AdmissionResult<LabImportReceipt>>;
  commitLabChanges?(context: RequestContext, input: LabChangesInput): Promise<AdmissionResult<LabChangesPreview>>;
  createVisionProject?(context: RequestContext, input: VisionProjectCreateInput): Promise<AdmissionResult<VisionProjectCreated>>;
  reviseTitrationBudget?(context: RequestContext, input: TitrationBudgetManagementInput): Promise<AdmissionResult<TaskControlView>>;
  resumeDropwise?(context: RequestContext, input: DropwiseResumeInput): Promise<AdmissionResult<TaskControlView>>;
  resumeTitration?(context: RequestContext, input: TitrationResumeInput): Promise<AdmissionResult<TaskControlView>>;
  controlTask?(operation: TaskControlOperation, context: RequestContext, input: TaskControlInput): Promise<AdmissionResult<TaskControlView>>;
  submit<K extends SubmitOperation>(operation: K, context: RequestContext, input: OperationInput<K>): Promise<AdmissionResult<OperationOutput<K>>>;
  query<K extends QueryOperation>(operation: K, principal: Principal, input: OperationInput<K>): Promise<QueryResult<OperationOutput<K>>>;
}
