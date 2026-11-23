import type { LabChange, LabChangesPreview } from "../../../contracts/src/lab-data-changes.js";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import type { SourceCatalog } from "../../../contracts/src/runtime-initialization.js";
import { QueryStatus, type QueryResult } from "../../../contracts/src/service-requests.js";
import { sameValue } from "./collections.js";

type Section = LabChange["section"];
type Inputs = { [S in Section]: Extract<LabChange, { section: S }> };
type Candidate = LabChangesPreview["changes"][number];
type Catalog = Pick<SourceCatalog, "drugs" | "batches">;
function reject(code: ApiErrorCode, message: string, index: number | null, current_version: number | null = null): QueryResult<never> {
  return { status: QueryStatus.Rejected, error: { code, message, details: { index, current_version } } };
}
function candidate<T extends { version: number }>(current: T | undefined, proposed: T): T {
  if (current && sameValue(current, proposed)) return proposed;
  return { ...proposed, version: proposed.version + 1 };
}

class CatalogChanges {
  private readonly drugs;
  private readonly batches;
  private readonly drugIds;
  readonly unique: boolean;
  constructor(catalog: Catalog, changes: readonly LabChange[]) {
    this.drugs = new Map(catalog.drugs.map(row => [row.drug_id.toLowerCase(), row]));
    this.batches = new Map(catalog.batches.map(row => [row.batch_id.toLowerCase(), row]));
    this.unique = this.drugs.size === catalog.drugs.length && this.batches.size === catalog.batches.length;
    this.drugIds = new Set(this.drugs.keys());
    for (const change of changes) if (change.section === LabDataSchemaName.Drugs) this.drugIds.add(change.id.toLowerCase());
  }

  private drug(change: Inputs[LabDataSchemaName.Drugs], index: number): QueryResult<Candidate> {
    const { section, expected_version, value } = change, id = change.id.toLowerCase();
    const current = this.drugs.get(id), version = current?.version ?? 0;
    if (version !== expected_version) return reject(ApiErrorCode.PreconditionFailed, "药品版本已变化。", index, version);
    const record = candidate(current, { ...value, drug_id: current?.drug_id ?? id, version });
    return { status: QueryStatus.Ok, data: { section, id, expected_version, record } };
  }

  private drugReference(id: string, current?: string): string {
    return current?.toLowerCase() === id ? current : this.drugs.get(id)?.drug_id ?? id;
  }

  private batch(change: Inputs[LabDataSchemaName.Batches], index: number): QueryResult<Candidate> {
    const { section, expected_version, value } = change, id = change.id.toLowerCase();
    const current = this.batches.get(id), version = current?.version ?? 0;
    if (version !== expected_version) return reject(ApiErrorCode.PreconditionFailed, "批次版本已变化。", index, version);
    const drugId = value.drug_id.toLowerCase();
    if (!this.drugIds.has(drugId)) return reject(ApiErrorCode.ValidationFailed, "批次引用的药品不存在。", index);
    const drug_id = this.drugReference(drugId, current?.drug_id);
    const record = candidate(current, { ...value, drug_id, batch_id: current?.batch_id ?? id, version });
    return { status: QueryStatus.Ok, data: { section, id, expected_version, record } };
  }

  private readonly handlers: { [S in Section]: (change: Inputs[S], index: number) => QueryResult<Candidate> } = {
    [LabDataSchemaName.Drugs]: (change, index) => this.drug(change, index),
    [LabDataSchemaName.Batches]: (change, index) => this.batch(change, index),
  };
  evaluate<S extends Section>(change: { [K in S]: Inputs[K] & { section: K } }[S], index: number): QueryResult<Candidate> {
    const section: S = change.section;
    return this.handlers[section](change, index);
  }
}

export function previewLabChanges(catalog: Catalog, changes: readonly LabChange[], maxRecords: number): QueryResult<LabChangesPreview> {
  if (changes.length > maxRecords) return reject(ApiErrorCode.ValidationFailed, "编辑条数超过配置上限。", null);
  const state = new CatalogChanges(catalog, changes);
  if (!state.unique) return reject(ApiErrorCode.InvalidConfiguration, "现场目录含重复身份。", null);
  const seen = new Set<string>(), prepared: Candidate[] = [];
  for (const [index, change] of changes.entries()) {
    const key = change.section + "/" + change.id.toLowerCase();
    if (seen.has(key)) return reject(ApiErrorCode.ValidationFailed, "同一次编辑含重复目标。", index);
    seen.add(key);
    const result = state.evaluate(change, index);
    if (result.status === QueryStatus.Rejected) return result;
    if (!Number.isSafeInteger(result.data.record.version)) return reject(ApiErrorCode.PreconditionFailed, "实体版本达到上限。", index);
    prepared.push(result.data);
  }
  return { status: QueryStatus.Ok, data: { changes: prepared } };
}
