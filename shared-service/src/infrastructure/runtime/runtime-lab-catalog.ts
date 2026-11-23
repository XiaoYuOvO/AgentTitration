import { createHash } from "node:crypto";
import type { LabCheckpointRow } from "../../../../contracts/src/lab-data-commit.js";
import { LabDataSchemaName } from "../../../../contracts/src/lab-data.js";
import type { PublishedLabRecords } from "../../application/service-catalog-query.js";
import { validLayoutBindings, validLayoutPositions } from "../../domain/runtime-data-references.js";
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
  if (!validLayoutPositions(record, original.required_waste_ids) || !validLayoutBindings(record, base.sources.rows)) throw new Error("Invalid published layout references.");
  const hash = createHash("sha256").update(catalogHash).update(JSON.stringify(record)).digest("hex");
  return { ...original, record, hash };
}

export function publishedLabCatalog(base: PublishedLabRecords, ledger: LabCatalogLedger): PublishedLabRecords {
  if (!ledger.base_hash) return base;
  if (ledger.base_hash !== base.drugs.hash) throw new Error("Catalog initialization hash differs from the journal.");
  const edits = ledger.checkpoint();
  const drugs = projectRows(base.drugs.rows, row => row.drug_id, edits, change => change.section === LabDataSchemaName.Drugs ? change.record : undefined);
  const batches = projectRows(base.batches.rows, row => row.batch_id, edits, change => change.section === LabDataSchemaName.Batches ? change.record : undefined);
  const drugRows = [...drugs.values()], batchRows = [...batches.values()];
  if (batchRows.some(row => !drugs.has(row.drug_id.toLowerCase()))) throw new Error("Unknown drug in published batch.");
  const hash = edits.some(row => row.change.section !== LabDataSchemaName.Layout)
    ? createHash("sha256").update(base.drugs.hash).update(JSON.stringify([drugRows, batchRows])).digest("hex") : base.drugs.hash;
  return { drugs: { rows: drugRows, hash }, batches: { rows: batchRows, hash }, sources: { ...base.sources, hash }, inventory: base.inventory,
    layout: projectLayout(base, edits, hash) };
}

export class RuntimeLabCatalog {
  private previous?: LabCatalogLedger;
  private view: PublishedLabRecords;
  constructor(private readonly base: PublishedLabRecords, private readonly current: () => LabCatalogLedger) { this.view = base; }
  read(): PublishedLabRecords {
    const ledger = this.current();
    if (ledger !== this.previous) {
      this.view = publishedLabCatalog(this.base, ledger);
      this.previous = ledger;
    }
    return this.view;
  }
}
