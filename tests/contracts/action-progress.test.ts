import { describe, expect, it } from "vitest";
import { CleanProgressSchema, DependencyVersionsSchema, TransferProgressSchema } from "../../contracts/src/action-subprogress.js";
import { createValidator } from "../../contracts/src/validation.js";
import { ShakeProgressSchema, StartupProgressSchema, WaitProgressSchema } from "../../contracts/src/action-progress.js";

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

const baseProgress = {
  schema_version: 1, action_id: id, action_index: 0, node_id: id, node_index: 0,
  dependency_versions: dependencies, pending_unit_id: null, completed: false,
};

describe("启动、等待和振荡进度", () => {
  it("保存启动所需资源，拒绝将任意管理对象当作参考资源", () => {
    const check = createValidator(StartupProgressSchema);
    const value = { ...baseProgress, action: "启动", stage: "reference", required_resources: ["X", "Z"], resource_index: 0, board_index: 0 };
    expect(check(value).valid).toBe(true);
    expect(check({ ...value, required_resources: ["VALVE"] }).valid).toBe(false);
    expect(check({ ...value, required_resources: ["X", "X"] }).valid).toBe(false);
  });

  it("等待保持已保存截止点，完成标记与阶段一致", () => {
    const check = createValidator(WaitProgressSchema);
    const value = { ...baseProgress, action: "等待", stage: "waiting", deadline_at: "2026-10-11T12:00:00Z" };
    expect(check(value).valid).toBe(true);
    expect(check({ ...value, completed: true }).valid).toBe(false);
    expect(check({ ...value, stage: "done" }).valid).toBe(false);
    expect(check({ ...value, stage: "done", completed: true }).valid).toBe(true);
    expect(check({ ...value, deadline_at: 1000 }).valid).toBe(false);
  });

  it("振荡逐阶段保存往返次数，拒绝其他动作的阶段", () => {
    const check = createValidator(ShakeProgressSchema);
    const value = { ...baseProgress, action: "振荡", stage: "return", cycle_index: 0, cycle_count: 2, deadline_at: null };
    expect(check(value).valid).toBe(true);
    expect(check({ ...value, stage: "aspirate" }).valid).toBe(false);
    expect(check({ ...value, cycle_count: 0 }).valid).toBe(false);
  });
});
