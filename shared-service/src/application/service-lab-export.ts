import { ClientPurpose } from "../../../contracts/src/common.js";
import { WriteStatus, type WriteResult } from "../../../contracts/src/journal.js";
import { LabDataWriteOperation } from "../../../contracts/src/lab-data-commit.js";
import { exportSections, LabExportInputSchema, type LabExportDraft, type LabExportInput, type LabExportReceipt } from "../../../contracts/src/lab-data-export.js";
import { ApiErrorCode, RequestStatus, type ApiError, type Principal, type RequestContext } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability, type QueryResult } from "../../../contracts/src/service-requests.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { AdmissionStatus, type AdmissionResult, type SerialCoordinator } from "../ports/admission.js";
import type { ServiceApplicationOptions } from "./service-application.js";
import type { PublishedLabRecords } from "./service-catalog-query.js";

import type { LabWorkbookAudit } from "../../../contracts/src/lab-data-import.js";
import type { LabExportFile, NormalizedWorkbook } from "../ports/requests.js";
export type PreparedLabExport = LabExportFile & { baseline: Uint8Array };
export interface LabExportStore {
  prepare(id: string, input: LabExportInput, catalog: PublishedLabRecords): Promise<QueryResult<PreparedLabExport>>;
  save(file: PreparedLabExport, correlation: LabExportDraft["correlation"], authorized: () => boolean): Promise<WriteResult | ApiError | null>;
  read(id: string): Promise<QueryResult<LabExportFile>>;
  decodeWorkbook(bytes: Uint8Array, audit: LabWorkbookAudit, recordLimit: number): Promise<QueryResult<NormalizedWorkbook>>;
  readBaseline(id: string): Promise<QueryResult<Uint8Array>>;
}
const validate = createValidator(LabExportInputSchema);
const unavailable = (): ApiError => ({ code: ApiErrorCode.StorageUnavailable, message: "实验数据导出存储不可用。", details: null });
const reject = (error: ApiError) => ({ status: AdmissionStatus.Rejected, request_registered: false, error } as const);

export class ServiceLabExport {
  constructor(private readonly options: ServiceApplicationOptions, private readonly serial: SerialCoordinator) {}
  private authorize(principal: Principal): ApiError | null {
    return this.options.validateCurrentIdentity(principal) ?? this.options.authorize(principal, ServiceCapability.DataEdit);
  }
  async create(context: RequestContext, input: LabExportInput): Promise<AdmissionResult<LabExportReceipt>> {
    const purpose = context.principal.purpose, store = this.options.lab_exports;
    if (purpose !== ClientPurpose.Management && purpose !== ClientPurpose.Mcp) return reject({ code: ApiErrorCode.PermissionDenied, message: "该用途不能导出现场数据。", details: null });
    if (!store) return reject(unavailable());
    if (!validate(input).valid) return reject({ code: ApiErrorCode.ValidationFailed, message: "导出范围或格式无效。", details: null });
    const normalized = { format: input.format, scope: exportSections.filter(section => input.scope.includes(section)) };
    const ready = () => this.authorize(context.principal) ?? (this.options.lab_writer?.writable() ? null : unavailable());
    return this.serial.run(() => {
      let candidate: PreparedLabExport, view: PublishedLabRecords;
      return this.options.admission.admit<LabExportReceipt>({ context, operation: LabDataWriteOperation.Export, canonical_content: normalized, control_priority: false }, {
        validateCurrentIdentity: this.options.validateCurrentIdentity,
        check: async () => {
          const denied = ready();
          if (denied) return denied;
          const current = this.options.catalog?.();
          if (!current) return unavailable();
          const result = await store.prepare(this.options.uuid(), normalized, current);
          if (result.status === QueryStatus.Rejected) return result.error;
          view = current; candidate = result.data;
          return null;
        },
        execute: async () => {
          const authorized = () => !ready() && this.options.catalog?.() === view;
          const result = await store.save(candidate, { purpose, request_id: context.request_id.toLowerCase() }, authorized);
          if (result && !("status" in result)) return { status: RequestStatus.Failed, task_id: null, result: null, error: result };
          if (result?.status === WriteStatus.Durable) return { status: RequestStatus.Succeeded, task_id: null, result: candidate.receipt, error: null };
          return { status: result?.status === WriteStatus.StorageFault ? RequestStatus.Unknown : RequestStatus.Failed, task_id: null, result: null, error: unavailable() };
        },
      });
    });
  }
  async decodeWorkbook(principal: Principal, bytes: Uint8Array, audit: LabWorkbookAudit, requestId?: string): Promise<QueryResult<NormalizedWorkbook>> {
    const denied = this.authorize(principal);
    if (denied || !this.options.lab_exports) return { status: QueryStatus.Rejected, error: denied ?? unavailable() };
    const registered = requestId && this.options.admission.get(principal.purpose, requestId);
    const recordLimit = registered ? Number.MAX_SAFE_INTEGER : this.options.lab_change_limit?.() ?? 0;
    const result = await this.options.lab_exports.decodeWorkbook(bytes, audit, recordLimit);
    const changed = this.authorize(principal);
    return changed ? { status: QueryStatus.Rejected, error: changed } : result;
  }
  async read(principal: Principal, id: string): Promise<QueryResult<LabExportFile>> {
    const denied = this.authorize(principal);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    if (!this.options.lab_exports) return { status: QueryStatus.Rejected, error: unavailable() };
    const result = await this.options.lab_exports.read(id);
    const changed = this.authorize(principal);
    return changed ? { status: QueryStatus.Rejected, error: changed } : result;
  }
}
