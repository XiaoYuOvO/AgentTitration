import type { Principal } from "../../../contracts/src/runtime.js";
import type { OperationInput, OperationOutput, QueryOperation, QueryResult } from "../../../contracts/src/service-requests.js";
import type { ServiceApplicationOptions } from "./service-application.js";

export abstract class ServiceQuery<K extends QueryOperation> {
  constructor(protected readonly options: ServiceApplicationOptions) {}
  abstract execute(principal: Principal, input: OperationInput<K>): QueryResult<OperationOutput<K>> | Promise<QueryResult<OperationOutput<K>>>;
}
