import { describe, expect, it } from "vitest";
import { LiquidPathSchema } from "../../contracts/src/liquid-path.js";
import { createValidator } from "../../contracts/src/validation.js";

const id = "00000000-0000-4000-8000-000000000001";
const known = { knowledge: "known", basis: "command_derived", evidence_ids: [id],
  device_state_version: 2, candidate: null, unknown_reason: null };
const contents = { volume_nl: { numerator: "900719925474099312345", denominator: "7" }, source_id: id, batch_id: id };
const syringe = { ...known, value: contents };
const output = { ...known, value: 500 };
const unknown = { knowledge: "unknown", value: null, basis: null, evidence_ids: [], device_state_version: 2,
  candidate: null, unknown_reason: "uninitialized" };
const liquid = { version: 1, knowledge: "known", syringe_contents: syringe,
  valve: { valve_version: 1, output_us: output }, last_source: null, last_completed_action: null,
  skip_basis: null, invalidated_by: null, evidence_ids: [id] };
const check = createValidator(LiquidPathSchema);

describe("液路逐项证据与汇总", () => {
  it("精确余量保留来源，阀输出与机械状态分开", () => {
    expect(check(liquid).valid).toBe(true);
    expect(check({ ...liquid, syringe_contents: { ...syringe, value: { ...contents, source_id: null, batch_id: null } } }).valid).toBe(true);
    expect(check({ ...liquid, valve: { ...liquid.valve, mechanical_position: "intake" } }).valid).toBe(false);
    expect(check({ ...liquid, syringe_contents: { ...syringe, value: { ...contents, volume_nl: 1 } } }).valid).toBe(false);
  });

  it("汇总未知仍保留另一项已知，不能覆盖逐项未知", () => {
    const syringeUnknown = { ...liquid, knowledge: "unknown", syringe_contents: unknown };
    const valveUnknown = { ...liquid, knowledge: "unknown", valve: { valve_version: null, output_us: unknown } };
    expect(check(syringeUnknown).valid).toBe(true);
    expect(check(valveUnknown).valid).toBe(true);
    expect(check({ ...syringeUnknown, valve: valveUnknown.valve }).valid).toBe(true);
    expect(check({ ...syringeUnknown, knowledge: "known" }).valid).toBe(false);
    expect(check({ ...valveUnknown, knowledge: "known" }).valid).toBe(false);
    expect(check({ ...liquid, knowledge: "unknown" }).valid).toBe(false);
    expect(check({ ...syringeUnknown, syringe_contents: { ...unknown, candidate: {
      value: contents, basis: "operator_declared", evidence_ids: [id], device_state_version: 1,
    } } }).valid).toBe(true);
  });

  it("来源、完成动作、跳过和失效依据使用闭合身份", () => {
    const populated = { ...liquid,
      last_source: { source_id: id, batch_id: null, layout_id: id, layout_version: 1 },
      last_completed_action: { action: "water", action_id: id, event_id: id },
      skip_basis: { kind: "water_completed", liquid_path_version: 1, source_id: null, batch_id: null, action: "water", evidence_ids: [id] },
      invalidated_by: { operation_id: null, reason: "recovery_required", event_id: id },
    };
    expect(check(populated).valid).toBe(true);
    expect(check({ ...populated, skip_basis: { ...populated.skip_basis, kind: "same_source", source_id: id, action: "add" } }).valid).toBe(true);
    expect(check({ ...populated, skip_basis: { ...populated.skip_basis, action: "add" } }).valid).toBe(false);
    expect(check({ ...populated, skip_basis: { ...populated.skip_basis, evidence_ids: [] } }).valid).toBe(false);
    expect(check({ ...populated, last_source: { ...populated.last_source, extra: true } }).valid).toBe(false);
    expect(check({ ...populated, invalidated_by: { ...populated.invalidated_by, reason: "anything" } }).valid).toBe(false);
    expect(check({ ...liquid, evidence_ids: [id, id] }).valid).toBe(false);
    expect(check({ ...liquid, extra: true }).valid).toBe(false);
  });
});
