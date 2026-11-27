import { LabChangesInputSchema, type LabChangesInput, type LabChangesPreview } from "../../../contracts/src/lab-data-changes.js";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { unreachableWorkPosition } from "../domain/hole-registration.js";
import { fieldHoleArrays, HoleFixture } from "../../../contracts/src/layout-fixtures.js";
import { sameValue } from "../domain/collections.js";
import { inspectFixture } from "../domain/fixture-geometry.js";
import type { Layout } from "../../../contracts/src/layout.js";
import { ApiErrorCode, type Principal } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability, ServiceOperation, type QueryResult } from "../../../contracts/src/service-requests.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { previewLabChanges } from "../domain/lab-data-changes.js";
import { ServiceQuery } from "./service-query.js";

import type { ServiceApplicationOptions } from "./service-application.js";

function fixtureChanged(before: Layout, after: Layout, fixture: HoleFixture) {
  const grid = { [HoleFixture.Platform]: "source_grid", [HoleFixture.Rack]: "rack_grid" } as const;
  const arrays = (layout: Layout) => (layout.hole_arrays ?? fieldHoleArrays)[fixture];
  const wasteMoved = fixture === HoleFixture.Platform && !sameValue(before.fixture_use?.waste ?? null, after.fixture_use?.waste ?? null);
  return wasteMoved || !sameValue(arrays(before), arrays(after)) || !sameValue(before[grid[fixture]], after[grid[fixture]])
    || !sameValue(before.hole_center_calibration?.[fixture], after.hole_center_calibration?.[fixture]);
}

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
  const snapshot = options.resources().snapshot;
  const issues = Object.values(HoleFixture).filter(f => fixtureChanged(catalog.layout.record, savedLayout.record, f))
    .flatMap(f => inspectFixture(savedLayout.record, snapshot, f).issues);
  if (issues.length) return { status: QueryStatus.Rejected, error: { code: ApiErrorCode.ValidationFailed,
    message: issues[0]!.message + " " + issues[0]!.remedy, details: { issues } } };
  const label = unreachableWorkPosition(savedLayout.record, [...sources.values()], snapshot);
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
