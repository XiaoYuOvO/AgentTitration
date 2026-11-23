import type { LabChange } from "../../../contracts/src/lab-data-changes.js";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { QueryStatus, type QueryResult } from "../../../contracts/src/service-requests.js";
import type { SourceContainer } from "../../../contracts/src/sources.js";

type SourceChange = Extract<LabChange, { section: LabDataSchemaName.Sources }>;
type Replacements = { batches: Map<string, string>; derived: { index: number; change: SourceChange }[] };

function directoryTargets(changes: readonly LabChange[]) {
  const newBatches = new Set<string>(), editedSources = new Set<string>();
  for (const change of changes) {
    if (change.section === LabDataSchemaName.Batches && change.expected_version === 0) newBatches.add(change.id.toLowerCase());
    if (change.section === LabDataSchemaName.Sources) editedSources.add(change.id.toLowerCase());
  }
  return { newBatches, editedSources };
}

export function prepareBatchReplacements(changes: readonly LabChange[], sources: readonly SourceContainer[]): QueryResult<Replacements> {
  const batches = new Map<string, string>(), derived: Replacements["derived"] = [];
  const requests = changes.flatMap((change, index) => change.section === LabDataSchemaName.Inventory && change.action === LabDataSchemaName.ReplaceBatch ? [{ change, index }] : []);
  if (!requests.length) return { status: QueryStatus.Ok, data: { batches, derived } };
  const { newBatches, editedSources } = directoryTargets(changes);
  const existing = new Map(sources.map(row => [row.source_id.toLowerCase(), row]));
  for (const { index, change } of requests) {
    const id = change.source_id.toLowerCase(), batch = change.new_batch.toLowerCase(), source = existing.get(id);
    if (source?.version !== change.expected_source_version) return { status: QueryStatus.Rejected, error: { code: ApiErrorCode.PreconditionFailed,
      message: "换批来源身份或版本已变化。", details: { index, current_version: source?.version ?? null } } };
    if (!newBatches.has(batch)) return { status: QueryStatus.Rejected, error: { code: ApiErrorCode.ValidationFailed,
      message: "换批须引用同组创建的新批次。", details: { index, current_version: null } } };
    batches.set(id, batch);
    if (!editedSources.has(id)) {
      const { source_id, schema_version: _schema, version, ...value } = source;
      derived.push({ index, change: { section: LabDataSchemaName.Sources, id: source_id, expected_version: version, value } });
    }
  }
  return { status: QueryStatus.Ok, data: { batches, derived } };
}
