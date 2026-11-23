import { createHash } from "node:crypto";
import type { LabExportDocument } from "../../../../contracts/src/lab-data-export.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { LabSheet } from "./export-workbook.js";
import type { CellLocations, WorkbookRow } from "./workbook-rows.js";

type Section = LabSheet.Drugs | LabSheet.Batches | LabSheet.Sources;
const fieldColumns = {
  [LabSheet.Drugs]: { drug_id: "drug_id", version: "version", name: "name", cas_number: "cas_number", description: "description" },
  [LabSheet.Batches]: { batch_id: "batch_id", version: "version", drug_id: "drug_id", concentration: "concentration_value",
    "concentration/value": "concentration_value", "concentration/unit": "concentration_unit", prepared_on: "prepared_on", notes: "notes" },
  [LabSheet.Sources]: { source_id: "source_id", version: "version", kind: "kind", batch_id: "batch_id", grid: "x",
    "grid/x": "x", "grid/y": "y", capacity_ml: "capacity_ml", active: "active" },
} satisfies Record<Section, Record<string, string>>;
const identity = { drugs: "drug_id", batches: "batch_id", sources: "source_id" } satisfies Record<Section, string>;

type Value = ReturnType<WorkbookRow["value"]>;
type Get = (field: string) => Value;
const values = {
  [LabSheet.Drugs]: get => ({ name: get("name"), cas_number: get("cas_number"), description: get("description") }),
  [LabSheet.Batches]: get => {
    const value = get("concentration_value"), unit = get("concentration_unit");
    return { drug_id: get("drug_id"), concentration: value === null && unit === null ? null : { value, unit },
      prepared_on: get("prepared_on"), notes: get("notes") };
  },
  [LabSheet.Sources]: get => {
    const kind = get("kind"), x = get("x"), y = get("y");
    return { kind, grid: kind === SourceContainerKind.Fixed && x === null && y === null ? null : { x, y },
      batch_id: get("batch_id"), capacity_ml: get("capacity_ml"), active: get("active") };
  },
} satisfies Record<Section, (get: Get) => object>;

class GeneratedIds {
  private readonly occurrences = new Map<string, number>();
  next(scope: string, section: Section, value: object): string {
    const key = JSON.stringify([scope, section, value]), n = this.occurrences.get(key) ?? 0;
    this.occurrences.set(key, n + 1);
    const bytes = createHash("sha256").update(key).update("/" + n).digest().subarray(0, 16);
    bytes[6] = (bytes[6]! & 15) | 0x80;
    bytes[8] = (bytes[8]! & 63) | 0x80;
    const h = bytes.toString("hex");
    return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-");
  }
}

function explicitColumns(section: Section) {
  const id = identity[section];
  return Object.fromEntries(Object.entries(fieldColumns[section]).map(([path, col]) =>
    [path === id ? "id" : path === "version" ? "expected_version" : "value/" + path, col]));
}

function originalRows(section: Section, key: string, base?: LabExportDocument) {
  const originals = new Map<string, Record<string, unknown>>();
  for (const item of base?.data[section] ?? []) {
    const record: Record<string, unknown> = item;
    originals.set(String(record[key]).toLowerCase(), record);
  }
  return originals;
}

function readId(row: WorkbookRow, key: string, path: string) {
  const value = row.value(key, path);
  if (value === null) return null;
  if (typeof value !== "string") return row.fail(key, path, "目录行身份须为文本。");
  return value.toLowerCase();
}

function initialVersion(row: WorkbookRow, path: string, version: Value, isNew: boolean) {
  if (isNew && version !== null && version !== 0) row.fail("version", path, "新增目录行的预期版本须为零。");
  return version ?? 0;
}

export function catalogRows(section: Section, rows: WorkbookRow[], base: LabExportDocument | undefined, changes: unknown[], locations: CellLocations) {
  const key = identity[section], generated = new GeneratedIds(), edited: unknown[] = [], seen = new Set<string>();
  const originals = originalRows(section, key, base);
  const scope = base?.export_id ?? "";
  for (const row of rows) {
    const target = "/document/data/" + section + "/" + edited.length;
    const id = readId(row, key, target + "/" + key), before = originals.get(id ?? "");
    const [path, columns] = before ? [target, fieldColumns[section]] as const : ["/changes/" + changes.length, explicitColumns(section)] as const;
    row.bind(locations, path, columns);
    const paths = new Map(Object.entries(columns).map(([field, col]) => [col, path + "/" + field]));
    const get = (col: string) => row.value(col, paths.get(col)!);
    const version = get("version"), value = values[section](get);
    const stable = id ?? generated.next(scope, section, value);
    if (seen.has(stable)) row.fail(key, paths.get(key)!, "目录行身份重复。");
    seen.add(stable);
    if (before) {
      edited.push({ ...before, ...value, [key]: stable, version });
    } else {
      const expected_version = initialVersion(row, paths.get("version")!, version, !!base || id === null);
      changes.push({ section, id: stable, expected_version, value });
    }
  }
  return edited;
}
