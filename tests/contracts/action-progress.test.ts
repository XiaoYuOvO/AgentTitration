import { describe, expect, it } from "vitest";
import { CleanProgressSchema, DependencyVersionsSchema, TransferProgressSchema } from "../../contracts/src/action-subprogress.js";
import { createValidator } from "../../contracts/src/validation.js";

const id = "00000000-0000-4000-8000-000000000001";
const dependencies = {
  device_state_version: null, resource_versions: {}, platform_version: null,
  valve_version: null, liquid_path_version: null, sources: [],
};
const clean = {
  strategy: "pre", stage: "intake_valve", cycle_index: 0, cycle_count: 1,
  waste_id: id, deadline_at: null, node_id: id, pending_unit_id: null,
};
const transfer = {
  stage: "pump", direction: "dispense", location: { kind: "target", tube_id: 0 },
  selected_steps: "9007199254740993", confirmed_steps: "0", source_id: id,
  batch_id: null, calibration_id: id, calibration_version: 1, node_id: id, pending_unit_id: id,
};

describe("动作依赖与组合子进度", () => {
  it("允许启动前没有依赖，保存设备与实时库存的独立版本", () => {
    const check = createValidator(DependencyVersionsSchema);
    expect(check(dependencies).valid).toBe(true);
    expect(check({ ...dependencies, resource_versions: { SYRINGE: 1 }, sources: [{
      source_id: id, batch_id: null, source_version: 2, inventory_id: id, inventory_version: 3,
    }] }).valid).toBe(true);
    expect(check({ ...dependencies, device_state_version: 0 }).valid).toBe(false);
    expect(check({ ...dependencies, resource_versions: { ANY: 1 } }).valid).toBe(false);
  });

  it("清洗保留稳定节点和在途身份，拒绝混入取排液阶段", () => {
    const check = createValidator(CleanProgressSchema);
    expect(check(clean).valid).toBe(true);
    expect(check({ ...clean, stage: "pump" }).valid).toBe(false);
    expect(check({ ...clean, cycle_count: 0 }).valid).toBe(false);
    expect(check({ ...clean, deadline_at: "2026-10-11T12:00:00" }).valid).toBe(false);
  });

  it("按位置判别字段，并用精确字符串区分选定量和确认量", () => {
    const check = createValidator(TransferProgressSchema);
    expect(check(transfer).valid).toBe(true);
    expect(check({ ...transfer, location: { kind: "source", source_id: id } }).valid).toBe(true);
    expect(check({ ...transfer, location: { kind: "waste", waste_id: id } }).valid).toBe(true);
    expect(check({ ...transfer, location: { kind: "target", source_id: id } }).valid).toBe(false);
    expect(check({ ...transfer, confirmed_steps: 0 }).valid).toBe(false);
    expect(check({ ...transfer, selected_steps: "1\n" }).valid).toBe(false);
  });
});
