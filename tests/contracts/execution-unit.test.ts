import { describe, expect, it } from "vitest";
import { ExecutionUnitSchema } from "../../contracts/src/execution-unit.js";
import { createValidator } from "../../contracts/src/validation.js";

const id = "00000000-0000-4000-8000-000000000001";
const dependencies = {
  device_state_version: null, resource_versions: {}, platform_version: null,
  valve_version: null, liquid_path_version: null, sources: [],
};
const progress = {
  schema_version: 1, action: "start", action_id: id, action_index: 0, node_id: id, node_index: 0,
  dependency_versions: dependencies, pending_unit_id: id, stage: "inspect", completed: false,
  required_resources: [], resource_index: 0, board_index: 0,
};
const effect = {
  member_index: 0, origin: "task", kind: "none", source_id: null, batch_id: null,
  calibration_id: null, calibration_version: null, requested_steps: "0",
  destination: { kind: "none" }, liquid_path_effect: "preserve",
};
const device = {
  schema_version: 1, kind: "device", unit_id: id, operation_id: id, node_id: id,
  plan_revision: 1, dependency_versions: dependencies, next_progress: progress,
  command: { operation: "PING", params: {} }, member_effects: [effect],
};
const pump = (resource: "SYRINGE" | "WATER") => ({ operation: "PMOVE", params: {
  pump: resource, delta_steps: 0, speed_raw: 0, pump_version: 1, valve_version: 1, timeout_ms: 1000,
} });
const parallel = { ...device, kind: "parallel", command: { operation: "PAR", params: {
  count: 2, members: [pump("SYRINGE"), pump("WATER")],
} }, member_effects: [effect, { ...effect, member_index: 1 }] };
const validate = createValidator(ExecutionUnitSchema);

describe("设备与并行执行单元", () => {
  it("保存原生描述、业务影响与待提交进度", () => {
    expect(validate(device).valid).toBe(true);
    expect(validate(parallel).valid).toBe(true);
    expect(validate({ ...device, command: parallel.command }).valid).toBe(false);
    expect(validate({ ...parallel, command: device.command }).valid).toBe(false);
  });

  it("单条和并行成员数量与下标均固定", () => {
    for (const member_effects of [[], [{ ...effect, member_index: 1 }], [effect, effect]]) {
      expect(validate({ ...device, member_effects }).valid).toBe(false);
    }
    for (const member_effects of [[effect], [effect, effect], [...parallel.member_effects, effect],
      [...parallel.member_effects].reverse()]) {
      expect(validate({ ...parallel, member_effects }).valid).toBe(false);
    }
  });

  it("身份、依赖和下一进度均使用严格模型", () => {
    expect(validate({ ...device, unit_id: "bad" }).valid).toBe(false);
    expect(validate({ ...device, plan_revision: 0 }).valid).toBe(false);
    expect(validate({ ...device, dependency_versions: { ...dependencies, token: "unexpected" } }).valid).toBe(false);
    expect(validate({ ...device, next_progress: { ...progress, stage: "done", completed: false } }).valid).toBe(false);
    expect(validate({ ...device, next_progress: null }).valid).toBe(false);
    expect(validate({ ...device, handle: {} }).valid).toBe(false);
    expect(validate({ ...device, member_effects: [{ ...effect, unexpected: true }] }).valid).toBe(false);
  });
});
