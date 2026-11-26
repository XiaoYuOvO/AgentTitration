import { nominalMlDisplay } from "../../domain/numeric.js";
import ExcelJS from "exceljs";
import type { LabExportDocument } from "../../../../contracts/src/lab-data-export.js";

export enum LabSheet {
  Meta = "meta", Drugs = "drugs", Batches = "batches", Sources = "sources", Inventory = "inventory",
  Targets = "targets", Cameras = "camera_positions", Waste = "waste_positions", Bindings = "bindings",
}
export const sheetColumns = {
  [LabSheet.Meta]: ["key", "value"],
  [LabSheet.Drugs]: ["drug_id", "version", "name", "cas_number", "description"],
  [LabSheet.Batches]: ["batch_id", "version", "drug_id", "concentration_value", "concentration_unit", "prepared_on", "notes"],
  [LabSheet.Sources]: ["source_id", "version", "kind", "batch_id", "x", "y", "capacity_ml", "active"],
  [LabSheet.Inventory]: ["source_id", "version", "knowledge", "remaining_ml", "reserved_ml", "action", "volume_ml", "reason", "new_batch", "expected_source_version"],
  [LabSheet.Targets]: ["tube_id", "x", "y", "depth_z", "capacity_ml", "camera_position_id"],
  [LabSheet.Cameras]: ["camera_position_id", "position"],
  [LabSheet.Waste]: ["waste_id", "x", "y", "depth_z"],
  [LabSheet.Bindings]: ["binding_id", "source_id"],
} satisfies Record<LabSheet, string[]>;

type Cell = string | boolean | number | null;
function writeSheet(book: ExcelJS.Workbook, name: LabSheet, rows: ReadonlyArray<Readonly<Record<string, Cell>>>) {
  const sheet = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = sheetColumns[name].map(header => ({ header, key: header, width: Math.max(14, header.length + 3) }));
  for (const row of rows) {
    const cells = sheetColumns[name].map(key => row[key] ?? null);
    sheet.addRow(cells);
  }
  sheet.getRow(1).font = { bold: true };
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columnCount } };
}

function metadata(doc: LabExportDocument) {
  const fields: Record<string, Cell> = { schema_version: doc.schema_version, export_id: doc.export_id,
    volume_id: doc.data_identity.volume_id, directory_file_id: doc.data_identity.directory_file_id, scope: JSON.stringify(doc.scope) };
  const layout = doc.data.layout;
  if (layout) Object.assign(fields, { layout_id: layout.layout_id, layout_version: layout.version, coordinate_unit: layout.coordinate_unit,
    source_grid: JSON.stringify(layout.source_grid) });
  if (layout?.hole_arrays) fields.hole_arrays = JSON.stringify(layout.hole_arrays);
  if (layout?.fixture_use) fields.fixture_use = JSON.stringify(layout.fixture_use);
  if (layout?.rack_grid) fields.rack_grid = JSON.stringify(layout.rack_grid);
  if (layout?.hole_center_calibration) fields.hole_center_calibration = JSON.stringify(layout.hole_center_calibration);
  return Object.entries(fields).map(([key, value]) => ({ key, value }));
}

function writeLayout(book: ExcelJS.Workbook, layout: LabExportDocument["data"]["layout"]) {
  writeSheet(book, LabSheet.Targets, layout?.targets ?? []);
  writeSheet(book, LabSheet.Cameras, layout?.camera_positions ?? []);
  writeSheet(book, LabSheet.Waste, layout?.waste_positions ?? []);
  writeSheet(book, LabSheet.Bindings, Object.entries(layout?.fixed_source_bindings ?? {}).map(([binding_id, source_id]) => ({ binding_id, source_id })));
}

export async function encodeLabWorkbook(doc: LabExportDocument): Promise<Buffer> {
  const book = new ExcelJS.Workbook(), { data } = doc;
  writeSheet(book, LabSheet.Meta, metadata(doc));
  writeSheet(book, LabSheet.Drugs, data.drugs ?? []);
  writeSheet(book, LabSheet.Batches, (data.batches ?? []).map(({ concentration, ...row }) => ({
    ...row, concentration_value: concentration?.value ?? null, concentration_unit: concentration?.unit ?? null })));
  writeSheet(book, LabSheet.Sources, (data.sources ?? []).map(({ grid, ...row }) => ({ ...row, x: grid?.x ?? null, y: grid?.y ?? null })));
  writeSheet(book, LabSheet.Inventory, (data.inventory ?? []).map(({ source_id, version, knowledge, remaining, reserved }) =>
    ({ source_id, version, knowledge, remaining_ml: remaining && nominalMlDisplay(remaining), reserved_ml: nominalMlDisplay(reserved), action: "keep" })));
  writeLayout(book, data.layout);
  return Buffer.from(await book.xlsx.writeBuffer());
}
