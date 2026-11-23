import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { LabDataSchemaName } from "../../contracts/src/lab-data.js";
import type { LabExportDocument } from "../../contracts/src/lab-data-export.js";
import { QueryStatus } from "../../contracts/src/service-requests.js";
import { encodeLabWorkbook } from "../src/infrastructure/lab-workbook/export-workbook.js";
import { decodeLabWorkbook } from "../src/infrastructure/lab-workbook/import-workbook.js";
import { checkWorkbookArchive } from "../src/infrastructure/lab-workbook/workbook-archive.js";

const id = "10000000-0000-4000-8000-000000000001";
const base: LabExportDocument = { schema_version: 1, export_id: id, data_identity: { volume_id: "1", directory_file_id: "2" },
  scope: [LabDataSchemaName.Drugs], data: { drugs: [] } };
const audit = { reason: "导入", authorization_source: "测试" };
async function workbook() {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Uint8Array.from(await encodeLabWorkbook(base)).buffer);
  return book;
}
const decode = async (book: ExcelJS.Workbook, limit = 10) => decodeLabWorkbook(Buffer.from(await book.xlsx.writeBuffer()), audit, limit,
  async () => ({ status: QueryStatus.Ok, data: Buffer.from(JSON.stringify(base)) }));

describe("现场工作簿导入边界", () => {
  it("没有导出身份时保留显式预期版本并解码批次日期", async () => {
    const book = await workbook(), meta = book.getWorksheet("meta")!;
    meta.eachRow(row => { if (row.getCell(1).value === "export_id") row.getCell(2).value = null; });
    book.getWorksheet("drugs")!.addRow([id, 2, "新名称"]);
    book.getWorksheet("batches")!.addRow([null, null, id, null, null, new Date("2026-11-21T00:00:00Z"), null]);
    const first = await decode(book);
    expect(first).toMatchObject({ status: QueryStatus.Ok, data: { input: { changes: [
      { id, expected_version: 2 }, { expected_version: 0, value: { prepared_on: "2026-11-21", drug_id: id } }] } } });
    if (first.status === QueryStatus.Ok) expect((await decode(book))).toMatchObject({ data: { input: first.data.input } });
  });
  it("拒绝越界分区、过量数据行和外部关系", async () => {
    const book = await workbook(), batches = book.getWorksheet("batches")!;
    batches.addRow([null, null, id]);
    expect(await decode(book)).toMatchObject({ status: QueryStatus.Rejected, error: { details: { sheet: "batches", row: 2, column: "A" } } });
    expect(await decode(book, 0)).toMatchObject({ status: QueryStatus.Rejected, error: { message: "导入记录数超过配置上限。" } });
    batches.getCell("G2").value = { text: "记录", hyperlink: "https://example.invalid/note" };
    await expect(checkWorkbookArchive(Buffer.from(await book.xlsx.writeBuffer()))).rejects.toThrow("工作簿包含外部链接");
  });
  it("按所有成员实际解压的总字节数执行限制", async () => {
    const zip = new JSZip();
    zip.file("one.txt", "abcdef"); zip.file("two.txt", "1234");
    const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    await expect(checkWorkbookArchive(bytes, 10)).resolves.toBeUndefined();
    await expect(checkWorkbookArchive(bytes, 9)).rejects.toThrow("字节上限");
  });
});
