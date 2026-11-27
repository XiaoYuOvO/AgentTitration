import { LabChangesInputSchema, type LabChangesInput, type LabChangesPreview } from "../../../contracts/src/lab-data-changes.js";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { unreachableWorkPosition } from "../domain/hole-registration.js";
import type { Layout } from "../../../contracts/src/layout.js";
import { ApiErrorCode, type Principal } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability, ServiceOperation, type QueryResult } from "../../../contracts/src/service-requests.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { previewLabChanges } from "../domain/lab-data-changes.js";
import { ServiceQuery } from "./service-query.js";

import type { ServiceApplicationOptions } from "./service-application.js";

export function evaluateLabChanges(options: ServiceApplicationOptions, input: LabChangesInput, catalog = options.catalog?.(), capturedLayout?: Layout): QueryResult<LabChangesPreview> {
  const limit = options.lab_change_limit?.();
  if (!catalog || limit === undefined) return { status: QueryStatus.Rejected, error: { code: ApiErrorCode.StorageUnavailable, message: "现场目录不可用。", details: null } };
  const result = previewLabChanges({ drugs: catalog.drugs.rows, batches: catalog.batches.rows, sources: catalog.sources.rows,
    ...(capturedLayout && { captured_layout: capturedLayout }), inventory: catalog.inventory.rows, layout: catalog.layout.record, required_waste_ids: catalog.layout.required_waste_ids }, input.changes, limit, options.uuid);
  if (result.status !== QueryStatus.Ok) return result;
  const savedLayout = result.data.changes.find(change => change.section === LabDataSchemaName.Layout);
  if (!savedLayout) return result;
  const sources = new Map(catalog.sources.rows.map(row => [row.source_id.toLowerCase(), row]));
  for (const change of result.data.changes) {
    if (change.section === LabDataSchemaName.Sources) sources.set(change.id.toLowerCase(), change.record);
  }
  const label = unreachableWorkPosition(savedLayout.record, [...sources.values()], options.resources().snapshot);
  if (label) return { status: QueryStatus.Rejected, error: { code: ApiErrorCode.ValidationFailed, message: label + " 的目标超出生效行程。", details: null } };
  return result;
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
