import { ClientPurpose } from "../../../contracts/src/common.js";
import { WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import type { WriteResult } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ReconciliationOperation, ReconciliationSubmitInputSchema } from "../../../contracts/src/reconciliation-submit.js";
import type { ReconciliationSubmitDraft, ReconciliationSubmitted, ReconciliationSubmitInput } from "../../../contracts/src/reconciliation-submit.js";
import { ApiErrorCode, RequestStatus } from "../../../contracts/src/runtime.js";
import type { ApiError, RequestContext } from "../../../contracts/src/runtime.js";
import { ServiceCapability } from "../../../contracts/src/service-requests.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { ReconciliationItemKind, ReconciliationStatus } from "../../../contracts/src/reconciliation-query.js";
import type { ReconciliationCase } from "../../../contracts/src/reconciliation-query.js";
import { AdmissionStatus } from "../ports/admission.js";
import type { AdmissionExecution, AdmissionResult, SerialCoordinator } from "../ports/admission.js";
import type { ServiceApplicationOptions } from "./service-application.js";

export type RecordReconciliation = (draft: ReconciliationSubmitDraft, authorized: () => boolean) => Promise<WriteResult>;
const validate = createValidator(ReconciliationSubmitInputSchema);
const error = (code: ApiErrorCode, message: string): ApiError => ({ code, message, details: null });
const unavailable = () => error(ApiErrorCode.StorageUnavailable, "当前无法写入核对记录。");
const rejected = (error: ApiError) => ({ status: AdmissionStatus.Rejected, request_registered: false, error } as const);

export class ServiceReconciliationSubmission {
  constructor(private readonly options: ServiceApplicationOptions, private readonly serial: SerialCoordinator,
    private readonly onResolved: (reconciliation: ReconciliationCase) => void) {}

  execute(context: RequestContext, input: ReconciliationSubmitInput): Promise<AdmissionResult<ReconciliationSubmitted>> {
    const { purpose } = context.principal;
    if (purpose !== ClientPurpose.Mcp && purpose !== ClientPurpose.Management) {
      return Promise.resolve(rejected(error(ApiErrorCode.PermissionDenied, "当前用途不能提交人工核对。")));
    }
    const { record_reconciliation, check_reconciliation, reconciliation_writable } = this.options;
    if (!record_reconciliation || !check_reconciliation || !this.options.reconciliation || !reconciliation_writable) {
      return Promise.resolve(rejected(unavailable()));
    }
    const checked = validate(input);
    if (!checked.valid) return Promise.resolve(rejected(error(ApiErrorCode.ValidationFailed, "核对登记参数无效。")));
    const payload = { ...checked.value, reconciliation_id: checked.value.reconciliation_id.toLowerCase(),
      observations: checked.value.observations.map(item => {
        if (item.kind === ReconciliationItemKind.HistoricalEffect) return { ...item, operation_id: item.operation_id.toLowerCase() };
        if (item.kind === ReconciliationItemKind.SourceStock) {
          return { ...item, source_id: item.source_id.toLowerCase(), batch_id: item.batch_id?.toLowerCase() ?? null };
        }
        return { ...item, evidence_ids: [item.evidence_ids[0].toLowerCase()] as const };
      }) };
    const permitted = () => this.options.authorize(context.principal, ServiceCapability.ReconciliationSubmit)
      ?? (reconciliation_writable() ? null : unavailable());
    return this.serial.run(() => this.options.admission.admit<ReconciliationSubmitted>({ context, operation: ReconciliationOperation.Submit,
      canonical_content: payload, control_priority: false }, {
      validateCurrentIdentity: this.options.validateCurrentIdentity,
      check: () => {
        const denied = permitted();
        if (denied) return denied;
        const code = check_reconciliation(payload);
        return code ? error(code, "核对项或当前案例版本不匹配。") : null;
      },
      execute: async () => {
        const result = await record_reconciliation({ event_type: JournalEventType.ReconciliationCommitted,
          correlation: { purpose, request_id: context.request_id.toLowerCase() }, payload }, () => permitted() === null);
        return this.completed(result, payload.reconciliation_id);
      },
    }));
  }

  private completed(result: WriteResult, id: string): AdmissionExecution<ReconciliationSubmitted> {
    const current = result.status === WriteStatus.Durable ? this.options.reconciliation?.(id) : null;
    if (current) {
      const { reconciliation_id, version, status, device_state_version, remaining_items } = current;
      if (status === ReconciliationStatus.Resolved) this.onResolved(current);
      return { status: RequestStatus.Succeeded, task_id: null, result: { reconciliation_id, version, status, device_state_version, remaining_items }, error: null };
    }
    const failure = result.status === WriteStatus.Rejected && result.code === WriteRejectionCode.VersionConflict
      ? error(ApiErrorCode.PreconditionFailed, "核对案例已变化。") : unavailable();
    return { status: result.status === WriteStatus.Rejected ? RequestStatus.Failed : RequestStatus.Unknown, task_id: null, result: null, error: failure };
  }
}
