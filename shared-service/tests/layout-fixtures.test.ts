import { describe, expect, it } from "vitest";
import { candidateGrid, candidateTube, fieldHoleArrays, gridPoint, validHoleArrays } from "../../contracts/src/layout-fixtures.js";
import { LabDataSchemaName } from "../../contracts/src/lab-data.js";
import type { LabExportDocument } from "../../contracts/src/lab-data-export.js";
import { QueryStatus } from "../../contracts/src/service-requests.js";
import { LabImportDiff } from "../src/domain/lab-import-diff.js";
import { encodeLabWorkbook } from "../src/infrastructure/lab-workbook/export-workbook.js";
import { decodeLabWorkbook } from "../src/infrastructure/lab-workbook/import-workbook.js";
import { createInitialRuntimeBundle } from "../src/infrastructure/runtime/initial-runtime-bundle.js";

describe("载物台与试管架几何", () => {
  const { layout } = createInitialRuntimeBundle();
  const arrays = { ...fieldHoleArrays, platform: { ...fieldHoleArrays.platform, x_pitch_mm: 45 },
    grid_reference: { x_pitch_mm: 30, y_pitch_mm: 30 }, rack_reference: { tube_id: 14, y_units_per_mm: -0.1 } };
  const fitted = { ...layout, hole_arrays: arrays };
  const doc: LabExportDocument = { schema_version: 1, export_id: layout.layout_id, data_identity: { volume_id: "1", directory_file_id: "2" },
    scope: [LabDataSchemaName.Layout], data: { layout } };

  it("仅在已有参考时计算位置，保留原点、向量方向及锚点管号", () => {
    expect(candidateTube(layout, 0)).toBeUndefined();
    expect(candidateGrid(layout)).toBeUndefined();
    const grid = candidateGrid({ ...fitted, source_grid: { origin: { x: 1, y: 2 }, x_vector: { x: -2, y: 0.5 }, y_vector: { x: 0.1, y: 1 } } })!;
    expect(gridPoint(grid, 4, 1)).toEqual({ x: -10.9, y: 6 });
    expect(candidateTube(fitted, 12)).toEqual({ x: 7.9, y: 11.3 });
    expect(candidateTube(fitted, 15)).toBeUndefined();
    expect(validHoleArrays({ ...arrays, rack: { ...arrays.rack, radius_mm: 10 } }, new Set([14]))).toBe(false);
    expect(validHoleArrays(arrays, new Set([0]))).toBe(false);
  });
  it("让新几何随 XLSX 往返，旧 JSON 文件修改目标时保留并发登记的几何", async () => {
    const saved = { ...doc, data: { layout: fitted } };
    const bytes = await encodeLabWorkbook(saved);
    const result = await decodeLabWorkbook(bytes, { reason: "几何往返", authorization_source: "测试" }, 300,
      async () => ({ status: QueryStatus.Ok, data: Buffer.from(JSON.stringify(saved)) }));
    expect(result).toMatchObject({ status: QueryStatus.Ok, data: { input: { document: { data: { layout: { hole_arrays: arrays } } } } } });
    const edited = structuredClone(doc);
    edited.data.layout!.targets[0]!.depth_z = 1.25;
    const diff = new LabImportDiff();
    diff.document(doc, edited, { layout: fitted });
    expect(diff.changes).toMatchObject([{ value: { hole_arrays: arrays } }]);
    const fromLegacy = new LabImportDiff();
    fromLegacy.document(doc, saved, { layout });
    expect(fromLegacy.changes).toMatchObject([{ value: { hole_arrays: arrays } }]);
  });
});
