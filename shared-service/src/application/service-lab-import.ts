import { LabExportDocumentSchema, type LabExportDocument } from "../../../contracts/src/lab-data-export.js";
import { LabImportInputSchema, type LabImportInput, type LabImportPreview } from "../../../contracts/src/lab-data-import.js";
import { ApiErrorCode, type ApiError, type Principal } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability, ServiceOperation, type QueryResult } from "../../../contracts/src/service-requests.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { LabImportDiff } from "../domain/lab-import-diff.js";
import { LabImportIssue } from "../domain/lab-import-fields.js";
import type { ServiceApplicationOptions } from "./service-application.js";
import { evaluateLabChanges } from "./service-lab-changes-preview.js";
import { ServiceQuery } from "./service-query.js";

const validateInput = createValidator(LabImportInputSchema), validateBase = createValidator(LabExportDocumentSchema);
const unavailable = (): QueryResult<never> => ({ status: QueryStatus.Rejected, error: { code: ApiErrorCode.StorageUnavailable, message: "现场导入基线不可用。", details: null } });

async function readBase(options: ServiceApplicationOptions, edited?: LabExportDocument): Promise<QueryResult<LabExportDocument | undefined>> {
  if (!edited) return { status: QueryStatus.Ok, data: undefined };
  if (!options.lab_exports) return unavailable();
  const result = await options.lab_exports.readBaseline(edited.export_id);
  if (result.status === QueryStatus.Rejected) return result;
  try {
    const checked = validateBase(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result.data)));
    return checked.valid ? { status: QueryStatus.Ok, data: checked.value } : unavailable();
  } catch { return unavailable(); }
}

function locate(error: ApiError, origins: string[]): ApiError {
  const details = error.details;
  if (details && typeof details === "object" && "index" in details && typeof details.index === "number") {
    return { ...error, details: { ...details, path: origins[details.index] ?? null } };
  }
  return error;
}
function mergeInput(input: LabImportInput, base: LabExportDocument | undefined, live: LabExportDocument["data"] | undefined, limit?: number): QueryResult<LabImportDiff> {
  const diff = new LabImportDiff(), explicit = input.changes ?? [];
  try {
    if ("document" in input) {
      if (!base) return unavailable();
      diff.document(base, input.document, live ?? base.data, limit === undefined ? undefined : limit - explicit.length);
    }
    diff.explicit(explicit, base?.scope);
    return { status: QueryStatus.Ok, data: diff };
  } catch (error) {
    if (error instanceof LabImportIssue) return { status: QueryStatus.Rejected, error: error.api };
    throw error;
  }
}
function evaluate(options: ServiceApplicationOptions, input: LabImportInput, base?: LabExportDocument): QueryResult<LabImportPreview> {
  const view = options.catalog?.(), limit = options.lab_change_limit?.();
  if (!view || limit === undefined) return unavailable();
  const merged = mergeInput(input, base, { drugs: view.drugs.rows, batches: view.batches.rows,
    sources: view.sources.rows, inventory: view.inventory.rows, layout: view.layout.record }, limit);
  if (merged.status === QueryStatus.Rejected) return merged;
  const diff = merged.data;
  const result = evaluateLabChanges(options, { changes: diff.changes, reason: input.reason, authorization_source: input.authorization_source }, view);
  if (result.status === QueryStatus.Ok) return { status: QueryStatus.Ok, data: { paths: diff.fields.paths, changes: result.data.changes } };
  return { status: QueryStatus.Rejected, error: locate(result.error, diff.origins) };
}

export async function prepareLabImport(options: ServiceApplicationOptions, principal: Principal, input: LabImportInput) {
  const denied = options.validateCurrentIdentity(principal) ?? options.authorize(principal, ServiceCapability.DataEdit);
  if (denied) return { status: QueryStatus.Rejected, error: denied } as const;
  const checked = validateInput(input);
  if (!checked.valid) return { status: QueryStatus.Rejected, error: { code: ApiErrorCode.ValidationFailed, message: "导入内容无效。", details: checked.issues } } as const;
  const base = await readBase(options, "document" in input ? input.document : undefined);
  const changed = options.validateCurrentIdentity(principal) ?? options.authorize(principal, ServiceCapability.DataEdit);
  if (changed) return { status: QueryStatus.Rejected, error: changed } as const;
  if (base.status === QueryStatus.Rejected) return base;
  return { status: QueryStatus.Ok, data: {
    export_id: base.data?.export_id.toLowerCase() ?? null,
    preview: () => evaluate(options, input, base.data),
    original: () => mergeInput(input, base.data, undefined),
  } } as const;
}

export class LabImportPreviewQuery extends ServiceQuery<ServiceOperation.LabImportPreview> {
  override async execute(principal: Principal, input: LabImportInput): Promise<QueryResult<LabImportPreview>> {
    const result = await prepareLabImport(this.options, principal, input);
    return result.status === QueryStatus.Rejected ? result : result.data.preview();
  }
}
