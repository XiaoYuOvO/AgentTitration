import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { createHash } from "node:crypto";
import type { LabCheckpointRow } from "../../../../contracts/src/lab-data-commit.js";
import { LabDataSchemaName } from "../../../../contracts/src/lab-data.js";
import type { PublishedLabRecords } from "../../application/service-catalog-query.js";
import { initialSourceInventory, sourceReferenceIssue } from "../../domain/lab-source-validation.js";
import { validLayoutPositions } from "../../domain/runtime-data-references.js";
import type { LabCatalogLedger } from "../persistence/lab-catalog-ledger.js";

function projectRows<T extends { version: number }>(base: T[], idOf: (row: T) => string, edits: LabCheckpointRow[],
  select: (change: LabCheckpointRow["change"]) => T | undefined): Map<string, T> {
  const rows = new Map(base.map(row => [idOf(row).toLowerCase(), row]));
  for (const { change, initial_version } of edits) {
    const record = select(change);
    if (!record) continue;
    const id = change.id.toLowerCase();
    if ((rows.get(id)?.version ?? 0) !== initial_version) throw new Error("Catalog baseline version differs.");
    rows.set(id, record);
  }
  return rows;
}

function projectLayout(base: PublishedLabRecords, edits: LabCheckpointRow[], catalogHash: string): PublishedLabRecords["layout"] {
  const rows = edits.filter(row => row.change.section === LabDataSchemaName.Layout);
  const entry = rows[0], original = base.layout;
  let record = original.record;
  if (entry && entry.change.section === LabDataSchemaName.Layout) {
    if (rows.length !== 1 || entry.initial_version !== record.version || entry.layout_base_hash !== original.hash
      || entry.change.id.toLowerCase() !== record.layout_id.toLowerCase()) throw new Error("Layout baseline differs.");
    record = entry.change.record;
  }
  if (!validLayoutPositions(record, original.required_waste_ids)) throw new Error("Invalid published layout references.");
  const hash = createHash("sha256").update(catalogHash).update(JSON.stringify(record)).digest("hex");
  return { ...original, record, hash };
}

type ReadInventory = (sourceId: string) => SimulationInventoryEntity | null;

function executionInventory(sources: PublishedLabRecords["sources"]["rows"], read: ReadInventory) {
  const rows = sources.map(source => {
    const entity = read(source.source_id);
    if (!entity || entity.value.batch_id?.toLowerCase() !== source.batch_id?.toLowerCase()) throw new Error("执行库存与来源批次不符。");
    const { value, version } = entity;
    const fields = { source_id: source.source_id, version, reserved: { ...value.reserved }, evidence_ids: [...value.evidence_ids] };
    return value.knowledge === StateCertainty.Known
      ? { ...fields, knowledge: value.knowledge, basis: value.basis, remaining: { ...value.remaining } }
      : { ...fields, knowledge: value.knowledge, basis: null, remaining: null };
  });
  return { byId: new Map(rows.map(row => [row.source_id.toLowerCase(), row])),
    view: { rows, hash: createHash("sha256").update(JSON.stringify(rows)).digest("hex") } };
}

function projectInventory(base: PublishedLabRecords["inventory"], sources: PublishedLabRecords["sources"]["rows"], edits: LabCheckpointRow[]) {
  const byId = new Map(base.rows.map(row => [row.source_id.toLowerCase(), row]));
  for (const source of sources) {
    const id = source.source_id.toLowerCase();
    if (!byId.has(id)) byId.set(id, initialSourceInventory(source.source_id));
  }
  const adjustments = edits.filter(row => row.change.section === LabDataSchemaName.Inventory);
  if (adjustments.some(row => row.inventory_base_hash !== base.hash || !byId.has(row.change.id.toLowerCase()))) throw new Error("Inventory baseline differs.");
  const published = projectRows([...byId.values()], row => row.source_id, adjustments, change => change.section === LabDataSchemaName.Inventory ? change.record : undefined);
  const rows = [...published.values()];
  const view = !adjustments.length && rows.length === base.rows.length ? base : { rows, hash: createHash("sha256").update(JSON.stringify(rows)).digest("hex") };
  return { byId: published, view };
}

export function publishedLabCatalog(base: PublishedLabRecords, ledger: LabCatalogLedger, readInventory?: ReadInventory): PublishedLabRecords {
  if (!ledger.base_hash && !readInventory) return base;
  if (ledger.base_hash && ledger.base_hash !== base.drugs.hash) throw new Error("Catalog initialization hash differs from the journal.");
  const edits = ledger.checkpoint();
  const drugs = projectRows(base.drugs.rows, row => row.drug_id, edits, change => change.section === LabDataSchemaName.Drugs ? change.record : undefined);
  const batches = projectRows(base.batches.rows, row => row.batch_id, edits, change => change.section === LabDataSchemaName.Batches ? change.record : undefined);
  const sources = projectRows(base.sources.rows, row => row.source_id, edits, change => change.section === LabDataSchemaName.Sources ? change.record : undefined);
  const drugRows = [...drugs.values()], batchRows = [...batches.values()], sourceRows = [...sources.values()];
  if (batchRows.some(row => !drugs.has(row.drug_id.toLowerCase()))) throw new Error("Unknown drug in published batch.");
  const hash = edits.some(row => row.change.section !== LabDataSchemaName.Layout && row.change.section !== LabDataSchemaName.Inventory)
    ? createHash("sha256").update(base.drugs.hash).update(JSON.stringify([drugRows, batchRows, sourceRows])).digest("hex") : base.drugs.hash;
  const layout = edits.some(row => row.change.section !== LabDataSchemaName.Inventory) ? projectLayout(base, edits, hash) : base.layout;
  if (edits.some(row => row.change.section === LabDataSchemaName.Inventory && row.inventory_base_hash !== base.inventory.hash)) throw new Error("Inventory baseline differs.");
  const inventory = readInventory ? executionInventory(sourceRows, readInventory) : projectInventory(base.inventory, sourceRows, edits);
  const issue = sourceReferenceIssue(sourceRows, new Set(batches.keys()), inventory.byId, layout.record);
  if (issue) throw new Error(issue.message);
  return { drugs: { rows: drugRows, hash }, batches: { rows: batchRows, hash }, sources: { rows: sourceRows, hash }, inventory: inventory.view, layout };
}

export class RuntimeLabCatalog {
  private previous?: LabCatalogLedger;
  private view: PublishedLabRecords;
  private inventoryRevision: number | undefined;
  constructor(private readonly base: PublishedLabRecords, private readonly current: () => LabCatalogLedger,
    private readonly execution?: { readInventory: ReadInventory; revision: () => number }) { this.view = base; }
  read(): PublishedLabRecords {
    const ledger = this.current(), revision = this.execution?.revision();
    if (ledger !== this.previous || revision !== this.inventoryRevision) {
      this.view = publishedLabCatalog(this.base, ledger, this.execution?.readInventory);
      this.inventoryRevision = revision;
      this.previous = ledger;
    }
    return this.view;
  }
}
