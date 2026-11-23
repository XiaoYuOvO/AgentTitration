import { describe, expect, it } from "vitest";
import { LabDataSchemaName, labDataSchemas } from "../../contracts/src/lab-data.js";
import { createValidator } from "../../contracts/src/validation.js";

const source_id = "01234567-89ab-cdef-0123-456789abcdef";
describe("实验数据字段契约", () => {
  it("盘点允许零，补充和换批分别核对增量和新批次身份", () => {
    const adjust = { source_id, expected_inventory_version: 3, observation: "已核对容器液量", volume_ml: 0 };
    const count = createValidator(labDataSchemas[LabDataSchemaName.Count]);
    const refill = createValidator(labDataSchemas[LabDataSchemaName.Replenish]);
    const replace = createValidator(labDataSchemas[LabDataSchemaName.ReplaceBatch]);
    expect(count({ ...adjust, action: "count" }).valid).toBe(true);
    expect(count({ ...adjust, action: "count", expected_inventory_version: 0 }).valid).toBe(false);
    expect(refill({ ...adjust, action: "replenish" }).valid).toBe(false);
    expect(refill({ ...adjust, action: "replenish", volume_ml: 0.000001 }).valid).toBe(true);
    expect(replace({ ...adjust, action: "replace_batch" }).valid).toBe(false);
    expect(replace({ ...adjust, action: "replace_batch", new_batch: source_id }).valid).toBe(false);
    expect(replace({ ...adjust, action: "replace_batch", new_batch: source_id, expected_source_version: 1 }).valid).toBe(true);
  });
  it("未知库存和已知零余额有不同的依据和证据要求", () => {
    const zero = { numerator: "0", denominator: "1" };
    const unknown = { source_id, version: 1, reserved: zero, remaining: null, basis: null, evidence_ids: [], knowledge: "unknown" };
    const validate = createValidator(labDataSchemas[LabDataSchemaName.Inventory]);
    expect(validate(unknown).valid).toBe(true);
    expect(validate({ ...unknown, remaining: zero }).valid).toBe(false);
    const known = { ...unknown, knowledge: "known", remaining: zero, basis: "operator_declared" };
    expect(validate(known).valid).toBe(false);
    expect(validate({ ...known, evidence_ids: [source_id] }).valid).toBe(true);
  });
});
