import { describe, expect, it } from "vitest";
import { candidateTube, fieldHoleArrays, gridPoint, validHoleArrays } from "../../contracts/src/layout-fixtures.js";
import { LabDataSchemaName } from "../../contracts/src/lab-data.js";
import type { LabExportDocument } from "../../contracts/src/lab-data-export.js";
import { QueryStatus } from "../../contracts/src/service-requests.js";
import { deriveLayoutPositions } from "../src/domain/runtime-data-references.js";
import { planHoleRegistration } from "../src/domain/hole-registration.js";
import { HoleFixture, type FixtureHole, type HoleCapture } from "../../contracts/src/layout-fixtures.js";
import { LabImportDiff } from "../src/domain/lab-import-diff.js";
import { encodeLabWorkbook } from "../src/infrastructure/lab-workbook/export-workbook.js";
import { decodeLabWorkbook } from "../src/infrastructure/lab-workbook/import-workbook.js";
import { createInitialRuntimeBundle } from "../src/infrastructure/runtime/initial-runtime-bundle.js";

describe("载物台与试管架几何", () => {
  const { layout } = createInitialRuntimeBundle();
  const arrays = { ...fieldHoleArrays, platform: { ...fieldHoleArrays.platform, x_pitch_mm: 45 } };
  const rack_grid = { anchor_tube_id: 14, origin: { x: 7.9, y: 7.9 }, hole_vector: { x: 0.4, y: -1.7 } };
  const fitted = { ...layout, hole_arrays: arrays, rack_grid, fixture_use: { liquids: [], waste: { x: 2, y: 1 }, tube_notes: [] } };
  const doc: LabExportDocument = { schema_version: 1, export_id: layout.layout_id, data_identity: { volume_id: "1", directory_file_id: "2" },
    scope: [LabDataSchemaName.Layout], data: { layout } };

  it("共用派生位置，独立目标保持原坐标", () => {
    expect(candidateTube(layout, 0)).toBeUndefined();
    expect(candidateTube(fitted, 12)).toEqual({ x: 7.1, y: 11.3 });
    expect(candidateTube(fitted, 15)).toBeUndefined();
    expect(validHoleArrays({ ...arrays, rack: { ...arrays.rack, radius_mm: 10 } })).toBe(false);
    const waste_id = layout.waste_positions[0]!.waste_id;
    const current = { ...fitted, fixture_use: { liquids: [], tube_notes: [], waste: { x: 2, y: 1 } } };
    const canonical = deriveLayoutPositions(current, [waste_id.toUpperCase()]);
    expect(canonical.targets[0]).toMatchObject(candidateTube(current, 0)!);
    expect(canonical.waste_positions[0]).toMatchObject(gridPoint(current.source_grid, 2, 1));
    expect(canonical.waste_positions[1]).toEqual(layout.waste_positions[1]);
  });

  it("三点载物台、两点试管架、独立校验与行程使用同一毫米换算", () => {
    const { snapshot } = createInitialRuntimeBundle();
    const sample = (hole: FixtureHole, x: number, y: number): HoleCapture => ({
      hole, request_id: layout.layout_id, layout_version: 1, device_id: layout.layout_id, generation: layout.layout_id,
      reference: "a".repeat(64), xy_calibration: "b".repeat(64), x_revision: 2, y_revision: 5, steps: { x: 0, y: 0 }, mm: { x, y },
    });
    const platform = (row: number, column: number, x: number, y: number) => sample({ fixture: HoleFixture.Platform, row, column }, x, y);
    const rack = (column: number, x: number, y: number) => sample({ fixture: HoleFixture.Rack, column }, x, y);
    const plan = (points: HoleCapture[]) => planHoleRegistration(layout, snapshot, points, [], []);
    const platformPlan = plan([platform(0, 0, 0, 0), platform(1, 0, 30, 1), platform(0, 1, 2, 30), platform(1, 1, 32, 32)]);
    expect(platformPlan.preview.deviations[0]?.error_mm).toBe(1);
    const rackPlan = plan([rack(0, 8, 0), rack(4, 10, 40), rack(2, 9, 20)]);
    expect(rackPlan.layout.targets[2]).toMatchObject({ x: 9, y: 20 });
    expect(rackPlan.preview.deviations[0]?.error_mm).toBe(0);
    expect(plan([rack(0, 500000, 0), rack(4, 500004, 40)]).preview.can_save).toBe(false);
  });
  it("让新几何随 XLSX 往返，当前 JSON 文件修改目标时保留并发登记的几何", async () => {
    const saved = { ...doc, data: { layout: fitted } };
    const bytes = await encodeLabWorkbook(saved);
    const result = await decodeLabWorkbook(bytes, { reason: "几何往返", authorization_source: "测试" }, 300,
      async () => ({ status: QueryStatus.Ok, data: Buffer.from(JSON.stringify(saved)) }));
    expect(result).toMatchObject({ status: QueryStatus.Ok, data: { input: { document: { data: { layout: { hole_arrays: arrays } } } } } });
    const edited = structuredClone(doc);
    edited.data.layout!.targets[0]!.depth_z = 1.25;
    const diff = new LabImportDiff();
    diff.document(doc, edited, { layout: fitted });
    expect(diff.changes).toMatchObject([{ value: { hole_arrays: arrays, rack_grid, fixture_use: fitted.fixture_use } }]);
    const conflict = new LabImportDiff();
    const concurrent = structuredClone(fitted);
    concurrent.targets[0]!.depth_z = 2.5;
    expect(() => conflict.document(doc, edited, { layout: concurrent })).toThrow("同时修改");
    const fromLegacy = new LabImportDiff();
    fromLegacy.document(doc, saved, { layout });
    expect(fromLegacy.changes).toMatchObject([{ value: { hole_arrays: arrays } }]);
  });
});
