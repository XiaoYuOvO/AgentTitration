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
    const checked = validateList(input), config = this.options.pagination;
    if (!checked.valid) return rejected(ApiErrorCode.InvalidRequest, "核对案例分页参数无效。");
    if (!this.options.list_reconciliations || !config) return rejected(ApiErrorCode.StorageUnavailable, "核对案例查询不可用。");
    const { scope = ReconciliationScope.Open, limit = config.page_default, cursor } = checked.value;
    if (limit > config.page_max) return rejected(ApiErrorCode.InvalidRequest, "核对案例分页参数无效。");
    const cases = this.options.list_reconciliations(scope);
    const tail = cases.at(-1);
    const key = JSON.stringify([ServiceOperation.ReconciliationsList, this.options.service_instance_id, principal.purpose,
      principal.credential_version, scope, cases.length, tail?.reconciliation_id, tail?.version]);
    const offset = cursor === undefined ? 0 : config.cursor.decode(key, cursor);
    if (offset === null) return rejected(ApiErrorCode.InvalidRequest, "核对案例游标无效或已失效。");
    const next = offset + limit;
    return { status: QueryStatus.Ok, data: { items: cases.slice(offset, next),
      next_cursor: next < cases.length ? config.cursor.encode(key, next) : null } };
  }
}

export class ReconciliationGetQuery extends ServiceQuery<ServiceOperation.ReconciliationGet> {
  override execute(principal: Principal, input: ReconciliationGetInput): QueryResult<ReconciliationCase> {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const checked = validateGet(input);
    if (!checked.valid) return rejected(ApiErrorCode.InvalidRequest, "核对案例标识无效。");
    if (!this.options.reconciliation) return rejected(ApiErrorCode.StorageUnavailable, "核对案例查询不可用。");
    const found = this.options.reconciliation(checked.value.reconciliation_id);
    return found
      ? { status: QueryStatus.Ok, data: found } : rejected(ApiErrorCode.NotFound, "核对案例不存在。");
  }
}
