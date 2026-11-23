import { createHash } from "node:crypto";
import type { LabCheckpointRow } from "../../../../contracts/src/lab-data-commit.js";
import { LabDataSchemaName } from "../../../../contracts/src/lab-data.js";
import type { PublishedLabRecords } from "../../application/service-catalog-query.js";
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

export function publishedLabCatalog(base: PublishedLabRecords, ledger: LabCatalogLedger): PublishedLabRecords {
  if (!ledger.base_hash) return base;
  if (ledger.base_hash !== base.drugs.hash) throw new Error("Catalog initialization hash differs from the journal.");
  const edits = ledger.checkpoint();
  const drugs = projectRows(base.drugs.rows, row => row.drug_id, edits, change => change.section === LabDataSchemaName.Drugs ? change.record : undefined);
  const batches = projectRows(base.batches.rows, row => row.batch_id, edits, change => change.section === LabDataSchemaName.Batches ? change.record : undefined);
  const drugRows = [...drugs.values()], batchRows = [...batches.values()];
  if (batchRows.some(row => !drugs.has(row.drug_id.toLowerCase()))) throw new Error("Unknown drug in published batch.");
  const hash = createHash("sha256").update(base.drugs.hash).update(JSON.stringify([drugRows, batchRows])).digest("hex");
  return { drugs: { rows: drugRows, hash }, batches: { rows: batchRows, hash }, sources: { ...base.sources, hash }, inventory: base.inventory };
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
