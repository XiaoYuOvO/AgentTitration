import { describe, expect, it } from "vitest";
import { LayoutGeometrySchema, LayoutSchema } from "../../contracts/src/layout.js";
import { createValidator } from "../../contracts/src/validation.js";

const id = "00000000-0000-4000-8000-000000000001";
const geometry = {
  schema_version: 1, layout_id: id, version: 1, coordinate_unit: "legacy_logic",
  source_grid: { origin: { x: 0, y: 0.05 }, x_vector: { x: 1, y: 0 }, y_vector: { x: 0, y: 1 } },
  targets: [{ tube_id: 0, x: 7.9, y: 0.2, depth_z: 1, capacity_ml: 3, camera_position_id: id }],
  camera_positions: [{ camera_position_id: id, position: 0 }],
  waste_positions: [{ waste_id: id, x: 7.3, y: 0.2, depth_z: 2 }],
};
const bindings = { valve_water: id, syringe_clean: id, water_pump: id, uv_pump: id };
const validateGeometry = createValidator(LayoutGeometrySchema);
const validateLayout = createValidator(LayoutSchema);

describe("布局几何与液源绑定", () => {
  it("分开校验快照几何和完整布局，共用来源保持同一身份", () => {
    expect(validateGeometry(geometry).valid).toBe(true);
    expect(validateLayout({ ...geometry, fixed_source_bindings: bindings }).valid).toBe(true);
    expect(validateGeometry({ ...geometry, fixed_source_bindings: bindings }).valid).toBe(false);
    expect(validateLayout(geometry).valid).toBe(false);
  });

  it("拒绝根、坐标、管位和绑定中的未知字段", () => {
    expect(validateGeometry({ ...geometry, extra: true }).valid).toBe(false);
    expect(validateGeometry({ ...geometry, source_grid: {
      ...geometry.source_grid, origin: { ...geometry.source_grid.origin, z: 0 },
    } }).valid).toBe(false);
    expect(validateGeometry({ ...geometry, targets: [{ ...geometry.targets[0], tube_alias: "0" }] }).valid).toBe(false);
    expect(validateLayout({ ...geometry, fixed_source_bindings: { ...bindings, extra: id } }).valid).toBe(false);
  });

  it("拒绝负深度、非正容量、非法身份及非有限坐标", () => {
    for (const invalid of [{ depth_z: -1 }, { capacity_ml: 0 }, { tube_id: 0.5 }, { camera_position_id: "camera-1" }]) {
      expect(validateGeometry({ ...geometry, targets: [{ ...geometry.targets[0], ...invalid }] }).valid).toBe(false);
    }
    expect(validateGeometry({ ...geometry, source_grid: {
      ...geometry.source_grid, origin: { x: Infinity, y: 0 },
    } }).valid).toBe(false);
    expect(validateLayout({ ...geometry, fixed_source_bindings: { ...bindings, water_pump: "source-1" } }).valid).toBe(false);
  });
});
