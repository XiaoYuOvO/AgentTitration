import type { Principal, RequestContext } from "../../../contracts/src/runtime.js";
import type { OperationInput, OperationOutput, QueryOperation, QueryResult, SubmitOperation } from "../../../contracts/src/service-requests.js";
import type { AdmissionResult } from "./admission.js";
import type { ReconciliationSubmitted, ReconciliationSubmitInput } from "../../../contracts/src/reconciliation-submit.js";
import type { VisionProjectCreateInput, VisionProjectCreated } from "../../../contracts/src/vision-project-create.js";
import type { TitrationBudgetManagementInput, TitrationResumeInput } from "../../../contracts/src/titration-management.js";
import type { WaitTaskControlInput, WaitTaskControlOperation, WaitTaskControlView } from "../../../contracts/src/wait-task-control.js";

import type { ServiceShutdownAccepted } from "../../../contracts/src/service-shutdown.js";

export interface ServiceApplicationPort {
  shutdownService?(context: RequestContext, reason: string): Promise<AdmissionResult<ServiceShutdownAccepted>>;
  submitReconciliation?(context: RequestContext, input: ReconciliationSubmitInput): Promise<AdmissionResult<ReconciliationSubmitted>>;
  createVisionProject?(context: RequestContext, input: VisionProjectCreateInput): Promise<AdmissionResult<VisionProjectCreated>>;
  reviseTitrationBudget?(context: RequestContext, input: TitrationBudgetManagementInput): Promise<AdmissionResult<WaitTaskControlView>>;
  resumeTitration?(context: RequestContext, input: TitrationResumeInput): Promise<AdmissionResult<WaitTaskControlView>>;
  controlWait?(operation: WaitTaskControlOperation, context: RequestContext, input: WaitTaskControlInput): Promise<AdmissionResult<WaitTaskControlView>>;
  submit<K extends SubmitOperation>(operation: K, context: RequestContext, input: OperationInput<K>): Promise<AdmissionResult<OperationOutput<K>>>;
  query<K extends QueryOperation>(operation: K, principal: Principal, input: OperationInput<K>): Promise<QueryResult<OperationOutput<K>>>;
}
