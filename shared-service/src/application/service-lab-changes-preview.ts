import { LabChangesInputSchema, type LabChangesInput, type LabChangesPreview } from "../../../contracts/src/lab-data-changes.js";
import { ApiErrorCode, type Principal } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability, ServiceOperation, type QueryResult } from "../../../contracts/src/service-requests.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { previewLabChanges } from "../domain/lab-data-changes.js";
import { ServiceQuery } from "./service-query.js";

import type { ServiceApplicationOptions } from "./service-application.js";

export function evaluateLabChanges(options: ServiceApplicationOptions, input: LabChangesInput, catalog = options.catalog?.()): QueryResult<LabChangesPreview> {
  const limit = options.lab_change_limit?.();
  if (!catalog || limit === undefined) return { status: QueryStatus.Rejected, error: { code: ApiErrorCode.StorageUnavailable, message: "现场目录不可用。", details: null } };
  return previewLabChanges({ drugs: catalog.drugs.rows, batches: catalog.batches.rows, sources: catalog.sources.rows,
    inventory: catalog.inventory.rows, layout: catalog.layout.record, required_waste_ids: catalog.layout.required_waste_ids }, input.changes, limit, options.uuid);
}
const validate = createValidator(LabChangesInputSchema);
export class LabChangesPreviewQuery extends ServiceQuery<ServiceOperation.LabChangesPreview> {
  override execute(principal: Principal, input: LabChangesInput): QueryResult<LabChangesPreview> {
    const denied = this.options.authorize(principal, ServiceCapability.DataEdit);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const checked = validate(input);
    if (!checked.valid) return { status: QueryStatus.Rejected, error: { code: ApiErrorCode.ValidationFailed, message: "编辑内容无效。", details: checked.issues } };
    return evaluateLabChanges(this.options, checked.value);
  }
}
