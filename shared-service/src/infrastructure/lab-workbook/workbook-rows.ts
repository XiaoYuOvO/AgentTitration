import ExcelJS from "exceljs";
import type { ApiError } from "../../../../contracts/src/runtime.js";
import { ApiErrorCode } from "../../../../contracts/src/runtime.js";
import { LabSheet, sheetColumns } from "./export-workbook.js";
import { checkWorkbookArchive } from "./workbook-archive.js";

type Address = { sheet: LabSheet; row: number; column: string };
export class WorkbookIssue extends Error {
  readonly api: ApiError;
  constructor(message: string, path: string, cell?: Address) {
    super(message);
    this.api = { code: ApiErrorCode.ValidationFailed, message, details: { path, ...cell } };
  }
}

export class CellLocations {
  private readonly entries = new Map<string, Address>();
  set(path: string, cell: Address) { this.entries.set(path, cell); }
  has(path: string) { return this.entries.has(path); }
  find(path: string) {
    let key = path;
    while (key && !this.entries.has(key)) key = key.slice(0, key.lastIndexOf("/"));
    return this.entries.get(key);
  }
  error(error: ApiError): ApiError {
    const info = error.details;
    if (info && typeof info === "object" && "path" in info && typeof info.path === "string") {
      return { ...error, details: { ...info, ...this.find(info.path) } };
    }
    return error;
  }
}

export class WorkbookRow {
  constructor(readonly sheet: LabSheet, private readonly row: ExcelJS.Row, private readonly columns: Map<string, number>) {}
  address(key: string): Address {
    const column = this.row.getCell(this.columns.get(key)!).$col$row.split("$")[1]!;
    return { sheet: this.sheet, row: this.row.number, column };
  }
  fail(key: string, path: string, message: string): never { throw new WorkbookIssue(message, path, this.address(key)); }
  value(key: string, path: string) {
    const v = this.row.getCell(this.columns.get(key)!).value;
    if (v == null || typeof v !== "object") return v ?? null;
    if (v instanceof Date && key === "prepared_on") return v.toISOString().slice(0, 10);
    if ("richText" in v) return v.richText.map(part => part.text).join("");
    return this.fail(key, path, "单元格须为字段规定的值，公式、链接和错误值无效。");
  }
  bind(locations: CellLocations, path: string, fields: Record<string, string>) {
    locations.set(path, this.address(Object.values(fields)[0]!));
    for (const [field, key] of Object.entries(fields)) locations.set(path + "/" + field, this.address(key));
  }
}

function headers(sheet: ExcelJS.Worksheet, name: LabSheet) {
  const result = new Map<string, number>(), fields = sheetColumns[name];
  sheet.getRow(1).eachCell((cell, index) => {
    const key = cell.value;
    if (typeof key !== "string" || !fields.includes(key) || result.has(key)) {
      throw new WorkbookIssue("工作表包含未知或重复表头。", "/workbook/" + name, { sheet: name, row: 1, column: cell.$col$row.split("$")[1]! });
    }
    result.set(key, index);
  });
  if (result.size !== fields.length) throw new WorkbookIssue("工作表缺少必需列。", "/workbook/" + name);
  return result;
}

export async function workbookTables(bytes: Uint8Array, limit: number) {
  await checkWorkbookArchive(bytes);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Uint8Array.from(bytes).buffer);
  const tables = new Map<LabSheet, WorkbookRow[]>();
  if (book.worksheets.length !== Object.values(LabSheet).length) throw new WorkbookIssue("工作簿须包含九张固定工作表。", "/workbook");
  let count = 0;
  for (const name of Object.values(LabSheet)) {
    const sheet = book.getWorksheet(name);
    if (!sheet) throw new WorkbookIssue("缺少工作表 " + name, "/workbook/" + name);
    const columns = headers(sheet, name), allowed = new Set(columns.values()), rows: WorkbookRow[] = [];
    sheet.eachRow((row, index) => {
      if (index === 1) return;
      if (name !== LabSheet.Meta && ++count > limit) throw new WorkbookIssue("导入记录数超过配置上限。", "/workbook/" + name);
      row.eachCell((_cell, col) => { if (!allowed.has(col)) throw new WorkbookIssue("数据单元格缺少列名。", "/workbook/" + name); });
      rows.push(new WorkbookRow(name, row, columns));
    });
    tables.set(name, rows);
  }
  return tables;
}
