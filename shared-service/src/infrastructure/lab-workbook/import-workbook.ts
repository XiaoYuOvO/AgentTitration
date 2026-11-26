import { Uuid } from "../../../../contracts/src/common.js";
import { LabExportDocumentSchema, LabFileFormat, type LabExportDocument } from "../../../../contracts/src/lab-data-export.js";
import { LabImportInputSchema, type LabWorkbookAudit } from "../../../../contracts/src/lab-data-import.js";
import { ApiErrorCode } from "../../../../contracts/src/runtime.js";
import { QueryStatus, type QueryResult } from "../../../../contracts/src/service-requests.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { NormalizedWorkbook } from "../../ports/requests.js";
import { LabSheet, sheetColumns } from "./export-workbook.js";
import { catalogRows } from "./workbook-catalog.js";
import { inventoryRows } from "./workbook-inventory.js";
import { CellLocations, workbookTables, WorkbookIssue, type WorkbookRow } from "./workbook-rows.js";

const validateId = createValidator(Uuid), validateBase = createValidator(LabExportDocumentSchema);
const validateInput = createValidator(LabImportInputSchema), validateScope = createValidator(LabExportDocumentSchema.properties.scope);
const layoutPath = "/document/data/layout";
const metaPaths = new Map(Object.entries({ export_id: "/document/export_id", schema_version: "/document/schema_version", scope: "/document/scope",
  volume_id: "/document/data_identity/volume_id", directory_file_id: "/document/data_identity/directory_file_id",
  layout_id: layoutPath + "/layout_id", layout_version: layoutPath + "/version", coordinate_unit: layoutPath + "/coordinate_unit",
  source_grid: layoutPath + "/source_grid", hole_arrays: layoutPath + "/hole_arrays", fixture_use: layoutPath + "/fixture_use",
  rack_grid: layoutPath + "/rack_grid", hole_center_calibration: layoutPath + "/hole_center_calibration" }));
type Tables = Map<LabSheet, WorkbookRow[]>;

class Metadata {
  private readonly entries = new Map<string, WorkbookRow>();
  constructor(rows: WorkbookRow[], private readonly locations: CellLocations) {
    for (const row of rows) {
      const key = row.value("key", "/workbook/meta");
      if (typeof key !== "string" || !metaPaths.has(key) || this.entries.has(key)) throw new WorkbookIssue("元数据名称未知或重复。", "/workbook/meta", row.address("key"));
      this.entries.set(key, row);
      const path = metaPaths.get(key)!;
      locations.set(path, row.address("value"));
      row.value("value", path);
    }
  }
  value(key: string) { return this.entries.get(key)?.value("value", metaPaths.get(key)!) ?? null; }
  fail(key: string, message: string): never { throw new WorkbookIssue(message, metaPaths.get(key)!, this.entries.get(key)?.address("value")); }
  json(key: string): unknown {
    const value = this.value(key);
    if (typeof value !== "string") return this.fail(key, "元数据须为 JSON 文本。");
    try { return JSON.parse(value); } catch { return this.fail(key, "元数据 JSON 无效。"); }
  }
  verify(base: LabExportDocument) {
    for (const [key, value] of Object.entries({ schema_version: base.schema_version, ...base.data_identity })) {
      if (this.value(key) !== value) this.fail(key, "元数据与导出登记不符。");
    }
    const scope = validateScope(this.json("scope"));
    if (!scope.valid || scope.value.length !== base.scope.length || !base.scope.every(s => scope.value.includes(s))) this.fail("scope", "范围与导出登记不符。");
  }
  layout(base: NonNullable<LabExportDocument["data"]["layout"]>, tables: Tables) {
    if (this.value("layout_id") !== base.layout_id) this.fail("layout_id", "布局身份须与基线一致。");
    if (this.value("layout_version") !== base.version) this.fail("layout_version", "布局版本须与基线一致。");
    const positions = (sheet: LabSheet.Targets | LabSheet.Cameras | LabSheet.Waste) => tables.get(sheet)!.map((row, i) => {
      const path = layoutPath + "/" + sheet + "/" + i, fields = sheetColumns[sheet];
      row.bind(this.locations, path, Object.fromEntries(fields.map(key => [key, key])));
      return Object.fromEntries(fields.map(key => [key, row.value(key, path + "/" + key)]));
    });
    const bindings: Record<string, unknown> = { ...base.fixed_source_bindings }, seen = new Set<string>();
    for (const row of tables.get(LabSheet.Bindings)!) {
      const root = layoutPath + "/fixed_source_bindings", id = row.value("binding_id", root);
      if (typeof id !== "string" || !Object.hasOwn(bindings, id) || seen.has(id)) throw new WorkbookIssue("绑定名称未知或重复。", root, row.address("binding_id"));
      seen.add(id);
      this.locations.set(root + "/" + id, row.address("source_id"));
      bindings[id] = row.value("source_id", root + "/" + id);
    }
    return { ...base, coordinate_unit: this.value("coordinate_unit"), source_grid: this.json("source_grid"),
      ...(this.entries.has("hole_arrays") ? { hole_arrays: this.json("hole_arrays") } : {}),
      ...(this.entries.has("fixture_use") ? { fixture_use: this.json("fixture_use") } : {}),
      ...(this.entries.has("rack_grid") ? { rack_grid: this.json("rack_grid") } : {}),
      ...(this.entries.has("hole_center_calibration") ? { hole_center_calibration: this.json("hole_center_calibration") } : {}),
      targets: positions(LabSheet.Targets), camera_positions: positions(LabSheet.Cameras), waste_positions: positions(LabSheet.Waste), fixed_source_bindings: bindings };
  }
}

function readSections(tables: Tables, meta: Metadata, base: LabExportDocument | undefined, locations: CellLocations) {
  const data: Record<string, unknown> = {}, changes: unknown[] = [];
  const requireScope = (sheet: LabSheet, section: keyof LabExportDocument["data"]) => {
    const rows = tables.get(sheet)!;
    if (rows.length && (base ? !Object.hasOwn(base.data, section) : section === "layout")) {
      throw new WorkbookIssue("数据行缺少对应范围的导出基线。", "/document/data/" + section, rows[0]!.address(sheetColumns[sheet][0]!));
    }
    return rows;
  };
  if (base) meta.verify(base);
  for (const section of [LabSheet.Drugs, LabSheet.Batches, LabSheet.Sources] as const) {
    const rows = catalogRows(section, requireScope(section, section), base, changes, locations);
    if (base?.data[section]) data[section] = rows;
  }
  inventoryRows(requireScope(LabSheet.Inventory, "inventory"), base, changes, locations);
  if (base?.data.inventory) data.inventory = [];
  for (const sheet of [LabSheet.Targets, LabSheet.Cameras, LabSheet.Waste, LabSheet.Bindings]) requireScope(sheet, "layout");
  if (base?.data.layout) data.layout = meta.layout(base.data.layout, tables);
  return { data, changes };
}

function normalize(tables: Tables, meta: Metadata, base: LabExportDocument | undefined, audit: LabWorkbookAudit, locations: CellLocations): NormalizedWorkbook {
  const { data, changes } = readSections(tables, meta, base, locations);
  const input = validateInput({ ...audit, format: LabFileFormat.Json, ...(base ? { document: { ...base, data } } : {}),
    ...(changes.length || !base ? { changes } : {}) });
  if (!input.valid) {
    const issue = input.issues.find(i => locations.has(i.path) && !["additionalProperties", "required", "anyOf", "const"].includes(i.code))
      ?? input.issues.find(i => locations.has(i.path)) ?? input.issues[0]!;
    throw new WorkbookIssue("工作簿字段无效。" + issue.message, issue.path, locations.find(issue.path));
  }
  return { input: input.value, locate: error => locations.error(error) };
}

export async function decodeLabWorkbook(bytes: Uint8Array, audit: LabWorkbookAudit, limit: number,
  read: (id: string) => Promise<QueryResult<Uint8Array>>): Promise<QueryResult<NormalizedWorkbook>> {
  try {
    const tables = await workbookTables(bytes, limit), locations = new CellLocations();
    const meta = new Metadata(tables.get(LabSheet.Meta)!, locations), id = meta.value("export_id");
    let base: LabExportDocument | undefined;
    if (id !== null) {
      const valid = validateId(id);
      if (!valid.valid) return meta.fail("export_id", "导出身份无效。");
      const stored = await read(valid.value.toLowerCase());
      if (stored.status === QueryStatus.Rejected) return { ...stored, error: { ...stored.error, details: { path: "/document/export_id", ...locations.find("/document/export_id") } } };
      try {
        const checked = validateBase(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(stored.data)));
        if (!checked.valid) throw new Error();
        base = checked.value;
      } catch { return { status: QueryStatus.Rejected, error: { code: ApiErrorCode.StorageUnavailable, message: "导出基线无效。", details: null } }; }
    }
    return { status: QueryStatus.Ok, data: normalize(tables, meta, base, audit, locations) };
  } catch (error) {
    return { status: QueryStatus.Rejected, error: error instanceof WorkbookIssue ? error.api : {
      code: ApiErrorCode.ValidationFailed, message: "无法读取工作簿，请核对 XLSX 文件和解压上限。", details: { path: "/workbook" } } };
  }
}
