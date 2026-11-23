import { ClientPurpose } from "../../../contracts/src/common.js";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { LabDataWriteOperation } from "../../../contracts/src/lab-data-commit.js";
import { LabChangesInputSchema, type LabChangesInput, type LabChangesPreview } from "../../../contracts/src/lab-data-changes.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ApiErrorCode, RequestStatus, type ApiError, type RequestContext } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability } from "../../../contracts/src/service-requests.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { AdmissionStatus, type AdmissionResult, type SerialCoordinator } from "../ports/admission.js";
import type { ServiceApplicationOptions } from "./service-application.js";
import { normalizeLayoutValue } from "../domain/lab-data-changes.js";
import { evaluateLabChanges } from "./service-lab-changes-preview.js";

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
  constructor(private readonly options: ServiceApplicationOptions, private readonly serial: SerialCoordinator) {}

  async commit(context: RequestContext, raw: LabChangesInput): Promise<AdmissionResult<LabChangesPreview>> {
    const purpose = context.principal.purpose;
    if (purpose !== ClientPurpose.Management && purpose !== ClientPurpose.Mcp) {
      return reject({ code: ApiErrorCode.PermissionDenied, message: "该用途不能编辑现场目录。", details: null });
    }
    const checked = validate(structuredClone(raw));
    if (!checked.valid) return reject({ code: ApiErrorCode.ValidationFailed, message: "编辑内容无效。", details: checked.issues });
    const input = checked.value;
    input.changes.forEach(normalizeIdentity);
    const store = this.options.lab_writer;
    if (!store) return reject(unavailable());
    const ready = () => this.options.authorize(context.principal, ServiceCapability.DataEdit) ?? (store.writable() ? null : unavailable());
    return this.serial.run(() => {
      const prepare = () => evaluateLabChanges(this.options, input);
      return this.options.admission.admit<LabChangesPreview>({ context, operation: LabDataWriteOperation.Commit, canonical_content: input,
        control_priority: false }, {
        validateCurrentIdentity: this.options.validateCurrentIdentity,
        check: () => {
          const denied = ready();
          if (denied) return denied;
          const result = prepare();
          return result.status === QueryStatus.Ok ? null : result.error;
        },
        execute: async () => {
          const denied = ready();
          if (denied) return { status: RequestStatus.Failed, task_id: null, result: null, error: denied };
          const result = prepare();
          if (result.status === QueryStatus.Rejected) return { status: RequestStatus.Failed, task_id: null, result: null, error: result.error };
          const changes = result.data.changes.filter(change => change.record.version !== change.expected_version);
          if (changes.length) {
            const outcome = await store.commit({ changes, reason: input.reason, authorization_source: input.authorization_source },
              { purpose, request_id: context.request_id.toLowerCase() }, () => ready() === null);
            if (outcome.status !== WriteStatus.Durable) return { status: outcome.status === WriteStatus.StorageFault ? RequestStatus.Unknown : RequestStatus.Failed,
              task_id: null, result: null, error: unavailable() };
          }
          return { status: RequestStatus.Succeeded, task_id: null, result: result.data, error: null };
        },
      });
    });
  }
}
