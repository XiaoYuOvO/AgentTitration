import { ReconciliationGetInputSchema, ReconciliationListInputSchema, ReconciliationScope } from "../../../contracts/src/reconciliation-query.js";
import type { ReconciliationCase, ReconciliationGetInput, ReconciliationListInput, ReconciliationPage } from "../../../contracts/src/reconciliation-query.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import type { Principal } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability, ServiceOperation } from "../../../contracts/src/service-requests.js";
import type { QueryResult } from "../../../contracts/src/service-requests.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { ServiceQuery } from "./service-query.js";

const validateList = createValidator(ReconciliationListInputSchema);
const validateGet = createValidator(ReconciliationGetInputSchema);
const rejected = (code: ApiErrorCode, message: string): QueryResult<never> => ({ status: QueryStatus.Rejected, error: { code, message, details: null } });

export class ReconciliationListQuery extends ServiceQuery<ServiceOperation.ReconciliationsList> {
  override execute(principal: Principal, input: ReconciliationListInput): QueryResult<ReconciliationPage> {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const checked = validateList(input);
    if (!checked.valid || checked.value.cursor !== undefined || (checked.value.limit ?? 1) > (this.options.pagination?.page_max ?? 200)) {
      return rejected(ApiErrorCode.InvalidRequest, "核对案例分页参数无效。");
    }
    if (!this.options.reconciliation) return rejected(ApiErrorCode.StorageUnavailable, "核对案例查询不可用。");
    const found = checked.value.scope === ReconciliationScope.Resolved ? null : this.options.reconciliation();
    if (!found) return { status: QueryStatus.Ok, data: { items: [], next_cursor: null } };
    const { reconciliation_id, status, version, device_id, device_state_version } = found;
    return { status: QueryStatus.Ok, data: { items: [{ reconciliation_id, status, version, device_id, device_state_version }], next_cursor: null } };
  }
}

export class ReconciliationGetQuery extends ServiceQuery<ServiceOperation.ReconciliationGet> {
  override execute(principal: Principal, input: ReconciliationGetInput): QueryResult<ReconciliationCase> {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const checked = validateGet(input);
    if (!checked.valid) return rejected(ApiErrorCode.InvalidRequest, "核对案例标识无效。");
    if (!this.options.reconciliation) return rejected(ApiErrorCode.StorageUnavailable, "核对案例查询不可用。");
    const found = this.options.reconciliation();
    return found && found.reconciliation_id.toLowerCase() === checked.value.reconciliation_id.toLowerCase()
      ? { status: QueryStatus.Ok, data: found } : rejected(ApiErrorCode.NotFound, "核对案例不存在。");
  }
}
