import { Type } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";
import { createPhysicalStateSchema } from "../../contracts/src/physical-state.js";
import { createValidator } from "../../contracts/src/validation.js";

const id = "00000000-0000-4000-8000-000000000001";
const check = createValidator(createPhysicalStateSchema(Type.Boolean()));
const known = { knowledge: "known", value: false, basis: "board_reported", evidence_ids: [id],
  device_state_version: 2, candidate: null, unknown_reason: null };
const candidate = { value: true, basis: "operator_declared", evidence_ids: [id], device_state_version: 1 };
const unknown = { ...known, knowledge: "unknown", value: null, basis: null, candidate, unknown_reason: "recovery_required" };

describe("逐项物理已知性", () => {
  it("当前已知false与未知值明确分开，旧真值保留候选和原版本", () => {
    expect(check(known).valid).toBe(true);
    expect(check(unknown).valid).toBe(true);
    expect(check({ ...unknown, candidate: null, evidence_ids: [], unknown_reason: "uninitialized" }).valid).toBe(true);
    expect(check({ ...unknown, value: false }).valid).toBe(false);
    expect(check({ ...unknown, basis: "operator_declared" }).valid).toBe(false);
    expect(check({ ...known, candidate }).valid).toBe(false);
    expect(check({ ...known, evidence_ids: [] }).valid).toBe(false);
  });

  it("候选沿用具体量类型，原因、证据和版本关闭非法值", () => {
    for (const change of [{ value: "true" }, { basis: "sensor" }, { evidence_ids: [id, id] },
      { device_state_version: 0 }, { unknown_reason: "communication_lost" }, { extra: true }]) {
      expect(check({ ...known, ...change }).valid).toBe(false);
    }
    for (const change of [{ value: 1 }, { evidence_ids: [] }, { device_state_version: 0 }, { extra: true }]) {
      expect(check({ ...unknown, candidate: { ...candidate, ...change } }).valid).toBe(false);
    }
    expect(check({ ...unknown, unknown_reason: null }).valid).toBe(false);
    expect(check({ ...unknown, unknown_reason: "anything" }).valid).toBe(false);
  });
});
