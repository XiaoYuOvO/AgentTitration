import { describe, expect, it } from "vitest";
import { SourceContainerSchema } from "../../contracts/src/sources.js";
import { createValidator } from "../../contracts/src/validation.js";

const id = "00000000-0000-4000-8000-000000000001";
const grid = { schema_version: 1, source_id: id, version: 1, kind: "grid", batch_id: id,
  grid: { x: 0, y: 1 }, capacity_ml: 10, active: true };
const fixed = { ...grid, kind: "fixed", batch_id: null, grid: null, capacity_ml: null };
const validate = createValidator(SourceContainerSchema);

describe("来源容器身份与位置", () => {
  it("区分网格批次与固定入口，允许未知容量和停用记录", () => {
    expect(validate(grid).valid).toBe(true);
    expect(validate(fixed).valid).toBe(true);
    expect(validate({ ...fixed, batch_id: id }).valid).toBe(true);
    expect(validate({ ...grid, active: false }).valid).toBe(true);
    expect(validate({ ...grid, batch_id: null }).valid).toBe(false);
    expect(validate({ ...fixed, grid: grid.grid }).valid).toBe(false);
  });

  it("拒绝非法格位、容量、身份与隐式类型转换", () => {
    for (const change of [{ grid: { x: -1, y: 0 } }, { grid: { x: 0.5, y: 0 } },
      { capacity_ml: 0 }, { capacity_ml: -1 }, { source_id: "source-1" }, { active: "true" }]) {
      expect(validate({ ...grid, ...change }).valid).toBe(false);
    }
  });

  it("容器与格位只接受已定义字段，余额由库存单独维护", () => {
    expect(validate({ ...grid, remaining: 10 }).valid).toBe(false);
    expect(validate({ ...grid, grid: { ...grid.grid, z: 1 } }).valid).toBe(false);
  });
});
