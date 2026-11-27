import { occupiedSources } from "./plan-preflight.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import type { LabImportInput, LabImportReceipt } from "../../../contracts/src/lab-data-import.js";
import { prepareLabImport } from "./service-lab-import.js";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { LabDataWriteOperation } from "../../../contracts/src/lab-data-commit.js";
import { LabChangesInputSchema, type LabChangesInput, type LabChangesPreview } from "../../../contracts/src/lab-data-changes.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ApiErrorCode, RequestStatus, type ApiError, type JsonValue, type RequestContext } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability, type QueryResult } from "../../../contracts/src/service-requests.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { AdmissionStatus, type AdmissionResult, type SerialCoordinator } from "../ports/admission.js";
import type { ServiceApplicationOptions } from "./service-application.js";
import { normalizeLayoutValue } from "../domain/lab-data-changes.js";
import { evaluateLabChanges } from "./service-lab-changes-preview.js";
import type { HolePlanInput } from "../../../contracts/src/hole-registration.js";

const validate = createValidator(LabChangesInputSchema);
const unavailable = (): ApiError => ({ code: ApiErrorCode.StorageUnavailable, message: "现场目录当前不可写。", details: null });
const reject = (error: ApiError) => ({ status: AdmissionStatus.Rejected, request_registered: false, error } as const);
function normalizeIdentity(change: LabChangesInput["changes"][number]): void {
  if (change.section === LabDataSchemaName.Inventory) {
    change.source_id = change.source_id.toLowerCase();
    if (change.action === LabDataSchemaName.ReplaceBatch) change.new_batch = change.new_batch.toLowerCase();
    return;
  }
  change.id = change.id.toLowerCase();
  if (change.section === LabDataSchemaName.Sources && change.value.batch_id !== null) change.value.batch_id = change.value.batch_id.toLowerCase();
  if (change.section === LabDataSchemaName.Layout) change.value = normalizeLayoutValue(change.value);
  if (change.section === LabDataSchemaName.Batches) change.value.drug_id = change.value.drug_id.toLowerCase();
}

export class ServiceLabChanges {
  constructor(private readonly options: ServiceApplicationOptions, private readonly serial: SerialCoordinator,
    private readonly activeTask: () => SimulationTaskEntity | null = () => null) {}

  async commit(context: RequestContext, raw: LabChangesInput): Promise<AdmissionResult<LabChangesPreview>> {
    const checked = validate(structuredClone(raw));
    if (!checked.valid) return reject({ code: ApiErrorCode.ValidationFailed, message: "编辑内容无效。", details: checked.issues });
    const input = checked.value;
    input.changes.forEach(normalizeIdentity);
    return this.commitGroup(context, LabDataWriteOperation.Commit, input, input, () => evaluateLabChanges(this.options, input), data => data);
  }

  commitHoleRegistration(context: RequestContext, input: HolePlanInput, prepare: () => QueryResult<LabChangesPreview>) {
    const audit = { reason: "登记实测孔心", authorization_source: "DSH 校准页确认" };
    return this.commitGroup(context, LabDataWriteOperation.HoleRegistration, input, audit, prepare, data => data);
  }

  async import(context: RequestContext, raw: LabImportInput): Promise<AdmissionResult<LabImportReceipt>> {
    const input = structuredClone(raw);
    const prepared = await prepareLabImport(this.options, context.principal, input);
    if (prepared.status === QueryStatus.Rejected) return reject(prepared.error);
    const original = prepared.data.original();
    if (original.status === QueryStatus.Rejected) return reject(original.error);
    const { export_id, preview } = prepared.data, { reason, authorization_source } = input;
    const changes = original.data.changes;
    changes.forEach(normalizeIdentity);
    const file = changes.slice(0, changes.length - (input.changes?.length ?? 0));
    const key = (change: typeof file[number]) => change.section + "/" + ("id" in change ? change.id : change.source_id);
    file.sort((a, b) => key(a).localeCompare(key(b), "en"));
    const audit = { reason, authorization_source, import_export_id: export_id };
    return this.commitGroup(context, LabDataWriteOperation.Import, { ...audit, file, changes: input.changes ?? [] }, audit,
      preview, (_data, changed_count) => ({ export_id, changed_count }));
  }

  private sourceOccupied(preview: LabChangesPreview): ApiError | null {
    const sources = preview.changes.filter(change => (change.section === LabDataSchemaName.Inventory || change.section === LabDataSchemaName.Sources)
      && change.record.version !== change.expected_version);
    if (!sources.length) return null;
    const task = this.activeTask();
    if (!task || task.value.snapshot.layout.layout_id !== this.options.catalog?.().layout.record.layout_id) return null;
    const held = occupiedSources(task.value.plan, task.value.snapshot);
    const ids = sources.map(change => change.id).filter(id => held.has(id.toLowerCase()));
    return ids.length ? { code: ApiErrorCode.ExperimentBusy, message: "运行中的计划正在使用该来源。", details: { task_id: task.entity_id, source_ids: ids } } : null;
  }

  private commitGroup<T extends JsonValue>(context: RequestContext, operation: LabDataWriteOperation, canonical_content: JsonValue,
    audit: Pick<LabChangesInput, "reason" | "authorization_source"> & { import_export_id?: string | null },
    prepare: () => QueryResult<LabChangesPreview>, receipt: (data: LabChangesPreview, count: number) => T): Promise<AdmissionResult<T>> {
    const purpose = context.principal.purpose;
    if (purpose !== ClientPurpose.Management && purpose !== ClientPurpose.Mcp) {
      return Promise.resolve(reject({ code: ApiErrorCode.PermissionDenied, message: "该用途不能编辑现场目录。", details: null }));
    }
    const store = this.options.lab_writer;
    if (!store) return Promise.resolve(reject(unavailable()));
    const ready = () => this.options.validateCurrentIdentity(context.principal) ?? this.options.authorize(context.principal, ServiceCapability.DataEdit) ?? (store.writable() ? null : unavailable());
    return this.serial.run(() => {
      return this.options.admission.admit<T>({ context, operation, canonical_content,
        control_priority: false }, {
        validateCurrentIdentity: this.options.validateCurrentIdentity,
        check: () => {
          const denied = ready();
          if (denied) return denied;
          const result = prepare();
          return result.status === QueryStatus.Ok ? this.sourceOccupied(result.data) : result.error;
        },
        execute: async () => {
          const denied = ready();
          if (denied) return { status: RequestStatus.Failed, task_id: null, result: null, error: denied };
          const result = prepare();
          if (result.status === QueryStatus.Rejected) return { status: RequestStatus.Failed, task_id: null, result: null, error: result.error };
          const changes = result.data.changes.filter(change => change.record.version !== change.expected_version);
          if (changes.length) {
            const outcome = await store.commit({ ...audit, changes },
              { purpose, request_id: context.request_id.toLowerCase() }, () => ready() === null);
            if (outcome.status !== WriteStatus.Durable) return { status: outcome.status === WriteStatus.StorageFault ? RequestStatus.Unknown : RequestStatus.Failed,
              task_id: null, result: null, error: unavailable() };
          }
          return { status: RequestStatus.Succeeded, task_id: null, result: receipt(result.data, changes.length), error: null };
        },
      });
    });
  }
}
