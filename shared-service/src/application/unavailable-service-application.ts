import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import type { ApiError, Principal, RequestContext } from "../../../contracts/src/runtime.js";
import { QueryStatus } from "../../../contracts/src/service-requests.js";
import type { OperationInput, OperationOutput, QueryOperation, QueryResult, SubmitOperation } from "../../../contracts/src/service-requests.js";
import { AdmissionStatus } from "../ports/admission.js";
import type { AdmissionResult } from "../ports/admission.js";
import type { ServiceApplicationPort } from "../ports/requests.js";

export class UnavailableServiceApplication implements ServiceApplicationPort {
  constructor(private readonly service_instance_id: string, private readonly validateIdentity: (principal: Principal) => ApiError | null) {}
  async submit<K extends SubmitOperation>(_operation: K, context: RequestContext, _input: OperationInput<K>): Promise<AdmissionResult<OperationOutput<K>>> {
    const invalid = this.validateIdentity(context.principal);
    const error = invalid ?? (context.service_instance_id.toLowerCase() !== this.service_instance_id
      ? { code: ApiErrorCode.InstanceMismatch, message: "服务实例已变化。", details: null } : this.unavailable());
    return { status: AdmissionStatus.Rejected, request_registered: false, error };
  }
  async query<K extends QueryOperation>(_operation: K, principal: Principal, _input: OperationInput<K>): Promise<QueryResult<OperationOutput<K>>> {
    return { status: QueryStatus.Rejected, error: this.validateIdentity(principal) ?? this.unavailable() };
  }
  private unavailable(): ApiError {
    return { code: ApiErrorCode.StorageUnavailable, message: "服务仅提供启动状态诊断，可写恢复尚未完成。", details: null };
  }
}
