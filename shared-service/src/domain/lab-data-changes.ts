import type { LabChange, LabChangesPreview } from "../../../contracts/src/lab-data-changes.js";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import type { Layout } from "../../../contracts/src/layout.js";
import { prepareBatchReplacements } from "./lab-batch-replacements.js";
import { prepareInventory } from "./lab-inventory-changes.js";
import { hasInventoryReservation, initialSourceInventory, sourceReferenceIssue, type LabInventory } from "./lab-source-validation.js";
import { deriveLayoutPositions, validLayoutPositions } from "./runtime-data-references.js";
import type { SourceCatalog } from "../../../contracts/src/runtime-initialization.js";
import { QueryStatus, type QueryResult } from "../../../contracts/src/service-requests.js";
import { sameValue } from "./collections.js";

type Section = LabChange["section"];
type Inputs = { [S in Section]: Extract<LabChange, { section: S }> };
type Candidate = LabChangesPreview["changes"][number];
type Catalog = Pick<SourceCatalog, "drugs" | "batches" | "sources"> & { inventory: LabInventory[]; layout: Layout; required_waste_ids: readonly string[]; captured_layout?: Layout };
function reject(code: ApiErrorCode, message: string, index: number | null, current_version: number | null = null): QueryResult<never> {
  return { status: QueryStatus.Rejected, error: { code, message, details: { index, current_version } } };
}
function candidate<T extends { version: number }>(current: T | undefined, proposed: T): T {
  if (current && sameValue(current, proposed)) return proposed;
  return { ...proposed, version: proposed.version + 1 };
}

export function normalizeLayoutValue(layout: Inputs[LabDataSchemaName.Layout]["value"]): Inputs[LabDataSchemaName.Layout]["value"] {
  const bindings = layout.fixed_source_bindings;
  return { ...layout, ...(layout.fixture_use && { fixture_use: { ...layout.fixture_use,
    liquids: layout.fixture_use.liquids.map(row => ({ ...row, source_id: row.source_id.toLowerCase() })) } }), targets: layout.targets.map(row => ({ ...row, camera_position_id: row.camera_position_id.toLowerCase() })),
    camera_positions: layout.camera_positions.map(row => ({ ...row, camera_position_id: row.camera_position_id.toLowerCase() })),
    waste_positions: layout.waste_positions.map(row => ({ ...row, waste_id: row.waste_id.toLowerCase() })),
    fixed_source_bindings: { valve_water: bindings.valve_water?.toLowerCase() ?? null, syringe_clean: bindings.syringe_clean?.toLowerCase() ?? null,
      water_pump: bindings.water_pump?.toLowerCase() ?? null, uv_pump: bindings.uv_pump?.toLowerCase() ?? null } };
}

function proposedSource(change: Inputs[LabDataSchemaName.Sources], current: SourceCatalog["sources"][number] | undefined, batch: string | undefined) {
  const proposed = { ...change.value, source_id: current?.source_id ?? change.id.toLowerCase(), version: current?.version ?? 0, schema_version: 1 as const };
  if (batch !== undefined) proposed.batch_id = batch;
  else if (proposed.batch_id !== null) proposed.batch_id = current?.batch_id ?? proposed.batch_id.toLowerCase();
  return candidate(current, proposed);
}

function validSourceBatch(requested: string | null, current: string | null, replacement: string | undefined): boolean {
  const batch = requested?.toLowerCase() ?? null;
  return batch === (current?.toLowerCase() ?? null) || batch === replacement;
}

function targetId(change: LabChange): string {
  return (change.section === LabDataSchemaName.Inventory ? change.source_id : change.id).toLowerCase();
}

class CatalogChanges {
  private readonly drugs;
  private readonly batches;
  private readonly drugIds;
  private readonly sources: Map<string, SourceCatalog["sources"][number]>;
  private readonly inventories;
  private proposedLayout;
  readonly unique: boolean;
  constructor(private readonly catalog: Catalog, changes: readonly LabChange[], private readonly uuid: () => string,
    private readonly replacements: ReadonlyMap<string, string>) {
    this.drugs = new Map(catalog.drugs.map(row => [row.drug_id.toLowerCase(), row]));
    this.batches = new Map(catalog.batches.map(row => [row.batch_id.toLowerCase(), row]));
    this.unique = this.drugs.size === catalog.drugs.length && this.batches.size === catalog.batches.length;
    this.sources = new Map(catalog.sources.map(row => [row.source_id.toLowerCase(), row]));
    this.inventories = new Map(catalog.inventory.map(row => [row.source_id.toLowerCase(), row]));
    this.proposedLayout = catalog.layout;
    this.drugIds = new Set(this.drugs.keys());
    for (const change of changes) {
      if (change.section === LabDataSchemaName.Drugs) this.drugIds.add(targetId(change));
      if (change.section === LabDataSchemaName.Sources && change.expected_version === 0 && !this.sources.has(targetId(change))) {
        this.inventories.set(targetId(change), initialSourceInventory(targetId(change)));
      }
    }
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
    this.batches.set(id, record);
    return { status: QueryStatus.Ok, data: { section, id, expected_version, record } };
  }

  private layout(change: Inputs[LabDataSchemaName.Layout], index: number): QueryResult<Candidate> {
    const { section, expected_layout_version: expected_version } = change, current = this.catalog.layout;
    if (change.id.toLowerCase() !== current.layout_id.toLowerCase() || expected_version !== current.version) {
      return reject(ApiErrorCode.PreconditionFailed, "现场布局身份或版本已变化。", index, current.version);
    }
    const proposed = deriveLayoutPositions({ ...normalizeLayoutValue(change.value),
      schema_version: current.schema_version, layout_id: current.layout_id, version: current.version }, this.catalog.required_waste_ids);
    const basis = this.catalog.captured_layout ?? current;
    if (!sameValue(proposed.hole_center_calibration, basis.hole_center_calibration)
      || (basis.hole_center_calibration?.platform && !sameValue(proposed.source_grid, basis.source_grid))
      || (basis.hole_center_calibration?.rack && !sameValue(proposed.rack_grid, basis.rack_grid))) {
      return reject(ApiErrorCode.ValidationFailed, "孔心定位依据和实测阵列须从已受理的采集记录发布。", index);
    }
    if (!validLayoutPositions(proposed, this.catalog.required_waste_ids)) {
      return reject(ApiErrorCode.ValidationFailed, "请核对孔径与孔距、锚点管号、位置唯一性及布局引用。", index);
    }
    const record = sameValue(proposed, normalizeLayoutValue(current)) ? current : { ...proposed, version: expected_version + 1 };
    this.proposedLayout = record;
    return { status: QueryStatus.Ok, data: { section, id: current.layout_id.toLowerCase(), expected_version, record: structuredClone(record) } };
  }

  private source(change: Inputs[LabDataSchemaName.Sources], index: number): QueryResult<Candidate> {
    const { section, expected_version, value } = change, id = change.id.toLowerCase();
    const current = this.sources.get(id), version = current?.version ?? 0;
    if (version !== expected_version) return reject(ApiErrorCode.PreconditionFailed, "来源版本已变化。", index, version);
    const batch = this.replacements.get(id);
    if (current && !validSourceBatch(value.batch_id, current.batch_id, batch)) {
      return reject(ApiErrorCode.ValidationFailed, "已有来源换批需提交换批库存操作。", index);
    }
    const record = proposedSource(change, current, batch);
    if (record.version !== version && hasInventoryReservation(this.inventories.get(id))) {
      return reject(ApiErrorCode.PreconditionFailed, "来源仍有库存预留。", index, version);
    }
    this.sources.set(id, record);
    return { status: QueryStatus.Ok, data: { section, id, expected_version, record } };
  }

  private inventory(change: Inputs[LabDataSchemaName.Inventory], index: number): QueryResult<Candidate> {
    const id = targetId(change);
    const result = prepareInventory(change, this.inventories.get(id), index, this.uuid);
    if (result.status === QueryStatus.Ok) this.inventories.set(id, result.data.record);
    return result;
  }

  finish(changes: readonly LabChange[], prepared: Candidate[]): QueryResult<LabChangesPreview> {
    const issue = sourceReferenceIssue([...this.sources.values()], new Set(this.batches.keys()), this.inventories, this.proposedLayout);
    if (!issue) return { status: QueryStatus.Ok, data: { changes: prepared } };
    const source = changes.findIndex(change => (change.section === LabDataSchemaName.Sources || change.section === LabDataSchemaName.Inventory) && issue.ids.includes(targetId(change)));
    const index = source >= 0 ? source : changes.findIndex(change => change.section === LabDataSchemaName.Layout);
    return reject(ApiErrorCode.ValidationFailed, issue.message, index >= 0 ? index : null);
  }

  private readonly handlers: { [S in Section]: (change: Inputs[S], index: number) => QueryResult<Candidate> } = {
    [LabDataSchemaName.Drugs]: (change, index) => this.drug(change, index),
    [LabDataSchemaName.Batches]: (change, index) => this.batch(change, index),
    [LabDataSchemaName.Sources]: (change, index) => this.source(change, index),
    [LabDataSchemaName.Inventory]: (change, index) => this.inventory(change, index),
    [LabDataSchemaName.Layout]: (change, index) => this.layout(change, index),
  };
  evaluate<S extends Section>(change: { [K in S]: Inputs[K] & { section: K } }[S], index: number): QueryResult<Candidate> {
    const section: S = change.section;
    return this.handlers[section](change, index);
  }
}

export function previewLabChanges(catalog: Catalog, changes: readonly LabChange[], maxRecords: number, uuid: () => string): QueryResult<LabChangesPreview> {
  if (changes.length > maxRecords) return reject(ApiErrorCode.ValidationFailed, "编辑条数超过配置上限。", null);
  const replacements = prepareBatchReplacements(changes, catalog.sources);
  if (replacements.status === QueryStatus.Rejected) return replacements;
  const state = new CatalogChanges(catalog, changes, uuid, replacements.data.batches);
  if (!state.unique) return reject(ApiErrorCode.InvalidConfiguration, "现场目录含重复身份。", null);
  const seen = new Set<string>(), prepared: Candidate[] = [];
  const entries = changes.map((change, index) => ({ index, change })).concat(replacements.data.derived);
  for (const { index, change } of entries) {
    const key = change.section + "/" + targetId(change);
    if (seen.has(key)) return reject(ApiErrorCode.ValidationFailed, "同一次编辑含重复目标。", index);
    seen.add(key);
    const result = state.evaluate(change, index);
    if (result.status === QueryStatus.Rejected) return result;
    if (!Number.isSafeInteger(result.data.record.version)) return reject(ApiErrorCode.PreconditionFailed, "实体版本达到上限。", index);
    prepared.push(result.data);
  }
  return state.finish(changes, prepared);
}
