import type { Principal, RequestContext } from "../../../contracts/src/runtime.js";
import type { OperationInput, OperationOutput, QueryOperation, QueryResult, SubmitOperation } from "../../../contracts/src/service-requests.js";
import type { AdmissionResult } from "./admission.js";

export interface ServiceApplicationPort {
  submit<K extends SubmitOperation>(operation: K, context: RequestContext, input: OperationInput<K>): Promise<AdmissionResult<OperationOutput<K>>>;
  query<K extends QueryOperation>(operation: K, principal: Principal, input: OperationInput<K>): Promise<QueryResult<OperationOutput<K>>>;
}
