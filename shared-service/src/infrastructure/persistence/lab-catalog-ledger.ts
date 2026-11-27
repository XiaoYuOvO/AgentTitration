import { LabCheckpointRowSchema, type LabCheckpointRow, type LabCommitDraft } from "../../../../contracts/src/lab-data-commit.js";
import { LabDataSchemaName } from "../../../../contracts/src/lab-data.js";
import type { LabChangesPreview } from "../../../../contracts/src/lab-data-changes.js";
import { createValidator } from "../../../../contracts/src/validation.js";

type Change = LabChangesPreview["changes"][number];
const validateRow = createValidator(LabCheckpointRowSchema);
function key(change: Change): string {
  const id = "source_id" in change.record ? change.record.source_id : "layout_id" in change.record ? change.record.layout_id : "batch_id" in change.record ? change.record.batch_id : change.record.drug_id;
  if (id.toLowerCase() !== change.id.toLowerCase() || change.record.version !== change.expected_version + 1) {
    throw new Error("Invalid catalog change identity or version.");
  }
  return change.section + "/" + id.toLowerCase();
}

type Basis = Pick<LabCheckpointRow, "layout_base_hash" | "inventory_base_hash">;
function sectionBasis(change: Change, basis: Basis, current?: LabCheckpointRow): Basis {
  const fields = { [LabDataSchemaName.Layout]: "layout_base_hash", [LabDataSchemaName.Inventory]: "inventory_base_hash" } as const;
  if (change.section !== LabDataSchemaName.Layout && change.section !== LabDataSchemaName.Inventory) return {};
  const field = fields[change.section], hash = basis[field];
  if (!hash || (current && current[field] !== hash)) throw new Error("Lab data baseline changed.");
  return { [field]: hash };
}

export class LabCatalogLedger {
  private constructor(private readonly rows: ReadonlyMap<string, LabCheckpointRow>, readonly base_hash?: string) {}
  static empty(): LabCatalogLedger { return new LabCatalogLedger(new Map()); }
  static restore(rows: readonly LabCheckpointRow[]): LabCatalogLedger {
    const entries = new Map<string, LabCheckpointRow>(), hash = rows[0]?.base_hash;
    for (const row of rows) {
      if (!validateRow(row).valid || row.base_hash !== hash || row.initial_version > row.change.expected_version) throw new Error("Invalid catalog checkpoint.");
      sectionBasis(row.change, row);
      const id = key(row.change);
      if (entries.has(id)) throw new Error("Duplicate catalog checkpoint row.");
      entries.set(id, structuredClone(row));
    }
    return new LabCatalogLedger(entries, hash);
  }
  checkpoint(): LabCheckpointRow[] { return structuredClone([...this.rows.values()]); }
  apply(payload: LabCommitDraft["payload"]): LabCatalogLedger {
    const { changes, base_hash } = payload;
    if (this.base_hash && this.base_hash !== base_hash) throw new Error("Catalog baseline changed.");
    const next = new Map(this.rows), seen = new Set<string>();
    for (const change of changes) {
      const id = key(change), current = this.rows.get(id);
      const trackedByEntity = payload.execution_inventory && change.section === LabDataSchemaName.Inventory;
      if (seen.has(id) || (current && !trackedByEntity && current.change.record.version !== change.expected_version)) throw new Error("Conflicting catalog version.");
      seen.add(id);
      next.set(id, { change: structuredClone(change), base_hash, ...sectionBasis(change, payload, current),
        initial_version: current?.initial_version ?? change.expected_version });
    }
    return new LabCatalogLedger(next, base_hash);
  }
}
