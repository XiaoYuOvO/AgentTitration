import { ClientPurpose } from "../../../contracts/src/common.js";
import { WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import type { Correlation, WriteResult } from "../../../contracts/src/journal.js";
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
    if (input.confirm_stop && (!input.refresh_evidence || purpose !== ClientPurpose.Management))
      return Promise.resolve(rejected(error(ApiErrorCode.PermissionDenied, "只有现场管理端可明确确认停止两板并采集证据。")));
    const payload = { ...checked.value, reconciliation_id: checked.value.reconciliation_id.toLowerCase(),
      observations: checked.value.observations.map(item => {
        if (item.kind === ReconciliationItemKind.HistoricalEffect) return { ...item, operation_id: item.operation_id.toLowerCase() };
        if (item.kind === ReconciliationItemKind.SourceStock) {
          return { ...item, source_id: item.source_id.toLowerCase(), batch_id: item.batch_id?.toLowerCase() ?? null };
        }
        return item.kind === ReconciliationItemKind.Stopped
          ? { ...item, evidence_ids: [item.evidence_ids[0].toLowerCase()] as const } : item;
      }) };
    const permitted = () => this.options.authorize(context.principal, ServiceCapability.ReconciliationSubmit)
      ?? (reconciliation_writable() ? null : unavailable());
    const operation = payload.refresh_evidence ? ReconciliationOperation.RefreshEvidence : ReconciliationOperation.Submit;
    return this.serial.run(() => this.options.admission.admit<ReconciliationSubmitted>({ context, operation,
      canonical_content: payload, control_priority: false }, {
      validateCurrentIdentity: this.options.validateCurrentIdentity,
      check: () => {
        const denied = permitted();
        if (denied) return denied;
        const code = check_reconciliation(payload);
        if (code) return error(code, "核对项或当前案例版本不匹配。");
        return payload.refresh_evidence ? this.checkCapture(payload.reconciliation_id, payload.confirm_stop) : null;
      },
      execute: async () => {
        if (payload.refresh_evidence) return this.capture(payload.reconciliation_id, permitted, { purpose, request_id: context.request_id }, payload.confirm_stop);
        const result = await record_reconciliation({ event_type: JournalEventType.ReconciliationCommitted,
          correlation: { purpose, request_id: context.request_id.toLowerCase() }, payload }, () => permitted() === null);
        return this.toAdmissionExecution(result, payload.reconciliation_id);
      },
    }));
  }

  private checkCapture(id: string, allowStop = false): ApiError | null {
    if (!this.options.capture_reconciliation_state) return error(ApiErrorCode.DeviceNotReady, "当前没有可采集的设备连接，请复核连接。");
    return allowStop || this.options.reconciliation?.(id)?.stop_event_id ? null : error(ApiErrorCode.PreconditionFailed, "当前案例缺少双板停止证据，请在问题处置页确认停止并读回。");
  }

  private async capture(id: string, permitted: () => ApiError | null, trace: Correlation, allowStop = false): Promise<AdmissionExecution<ReconciliationSubmitted>> {
    const before = this.options.reconciliation?.(id), collect = this.options.capture_reconciliation_state;
    const denied = permitted() ?? this.checkCapture(id, allowStop);
    if (denied || !collect) return { status: RequestStatus.Failed, task_id: null, result: null, error: denied ?? unavailable() };
    try {
      await collect(allowStop && !before?.stop_event_id, () => permitted() === null, trace);
      const current = this.options.reconciliation?.(id);
      if (current?.system_state_event_id && current.system_state_event_id !== before?.system_state_event_id) return this.succeeded(current);
    } catch (cause) {
      if (!this.options.reconciliation_writable?.()) return { status: RequestStatus.Unknown, task_id: null, result: null, error: unavailable() };
      return { status: RequestStatus.Failed, task_id: null, result: null, error: error(ApiErrorCode.PreconditionFailed,
        cause instanceof Error ? cause.message : "未能取得设备停机读回。") };
    }
    return { status: RequestStatus.Failed, task_id: null, result: null,
      error: error(ApiErrorCode.PreconditionFailed, "设备状态未满足核对条件。") };
  }

  private succeeded(current: ReconciliationCase): AdmissionExecution<ReconciliationSubmitted> {
    const { reconciliation_id, version, status, device_state_version, remaining_items, system_state_event_id } = current;
    if (status === ReconciliationStatus.Resolved) this.onResolved(current);
    return { status: RequestStatus.Succeeded, task_id: null, result: { reconciliation_id, version, status, device_state_version, remaining_items,
      ...(system_state_event_id ? { system_state_event_id } : {}) }, error: null };
  }

  private toAdmissionExecution(result: WriteResult, id: string): AdmissionExecution<ReconciliationSubmitted> {
    const current = result.status === WriteStatus.Durable ? this.options.reconciliation?.(id) : null;
    if (current) return this.succeeded(current);
    const failure = result.status === WriteStatus.Rejected && result.code === WriteRejectionCode.VersionConflict
      ? error(ApiErrorCode.PreconditionFailed, "核对案例已变化。") : unavailable();
    return { status: result.status === WriteStatus.Rejected ? RequestStatus.Failed : RequestStatus.Unknown, task_id: null, result: null, error: failure };
  }
}
