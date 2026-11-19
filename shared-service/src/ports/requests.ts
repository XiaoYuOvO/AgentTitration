import type { Principal, RequestContext } from "../../../contracts/src/runtime.js";
import type { OperationInput, OperationOutput, QueryOperation, QueryResult, SubmitOperation } from "../../../contracts/src/service-requests.js";
import type { AdmissionResult } from "./admission.js";
import type { WaitTaskControlInput, WaitTaskControlOperation, WaitTaskControlView } from "../../../contracts/src/wait-task-control.js";

export interface ServiceApplicationPort {
  controlWait?(operation: WaitTaskControlOperation, context: RequestContext, input: WaitTaskControlInput): Promise<AdmissionResult<WaitTaskControlView>>;
  submit<K extends SubmitOperation>(operation: K, context: RequestContext, input: OperationInput<K>): Promise<AdmissionResult<OperationOutput<K>>>;
  query<K extends QueryOperation>(operation: K, principal: Principal, input: OperationInput<K>): Promise<QueryResult<OperationOutput<K>>>;
}
