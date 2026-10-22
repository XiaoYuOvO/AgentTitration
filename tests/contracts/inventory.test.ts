import { describe, expect, it } from "vitest";
import { SimulationInventoryEntitySchema, SimulationInventorySchema } from "../../contracts/src/inventory.js";
import { createValidator } from "../../contracts/src/validation.js";

const id = "00000000-0000-4000-8000-000000000041";
const event = "00000000-0000-4000-8000-000000000001";
const amount = { numerator: "900719925474099312345", denominator: "7" };
const known = { schema_version: 1, mock: true, source_id: id, batch_id: null, knowledge: "known",
  remaining: amount, reserved: { numerator: "1", denominator: "3" }, basis: "operator_declared",
  evidence_ids: [event], device_state_version: null, candidate: null, unknown_reason: null, unresolved_effects: [] };
const candidate = { remaining: amount, batch_id: event, basis: "operator_declared",
  evidence_ids: [event], device_state_version: 1 };
const unknown = { ...known, knowledge: "unknown", remaining: null, basis: null, candidate,
  unknown_reason: "operation_unknown", unresolved_effects: [event] };
const check = createValidator(SimulationInventorySchema);

describe("模拟库存的已知量与未知占用", () => {
  it("保留超安全整数的精确比例、预留和旧批次候选", () => {
    expect(check(known).valid).toBe(true);
    expect(check(unknown).valid).toBe(true);
    expect(unknown.reserved).toEqual({ numerator: "1", denominator: "3" });
    expect(check({ ...unknown, candidate: null, evidence_ids: [], unknown_reason: "uninitialized", unresolved_effects: [] }).valid).toBe(true);
    expect(check({ ...known, basis: "measured", device_state_version: 1 }).valid).toBe(true);
  });

  it("未知余额不能伪装为零或当前已知依据", () => {
    for (const change of [{ remaining: { numerator: "0", denominator: "1" } }, { basis: "command_derived" },
      { unknown_reason: null }, { unknown_reason: "unexpected" }, { unresolved_effects: [event, event] }]) {
      expect(check({ ...unknown, ...change }).valid).toBe(false);
    }
    for (const change of [{ remaining: null }, { candidate }, { evidence_ids: [] },
      { unknown_reason: "operation_unknown" }, { unresolved_effects: [event] }]) {
      expect(check({ ...known, ...change }).valid).toBe(false);
    }
  });

  it("金额词法与候选、库存、信封均关闭未知字段", () => {
    for (const remaining of [{ numerator: "-1", denominator: "1" }, { numerator: "01", denominator: "1" },
      { numerator: "1", denominator: "0" }, { numerator: 1, denominator: "1" }, { ...amount, extra: true }]) {
      expect(check({ ...known, remaining }).valid).toBe(false);
    }
    expect(check({ ...unknown, candidate: { ...candidate, extra: true } }).valid).toBe(false);
    expect(check({ ...known, mock: false }).valid).toBe(false);
    expect(check({ ...known, extra: true }).valid).toBe(false);
    const entity = { entity_kind: "inventory", entity_id: id, version: 1, value: unknown };
    const checkEntity = createValidator(SimulationInventoryEntitySchema);
    expect(checkEntity(entity).valid).toBe(true);
    expect(checkEntity({ ...entity, version: 0 }).valid).toBe(false);
    expect(checkEntity({ ...entity, extra: true }).valid).toBe(false);
  });
});
