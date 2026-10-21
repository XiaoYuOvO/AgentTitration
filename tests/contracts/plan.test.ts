import { describe, expect, it } from "vitest";
import { ActionSchema, PlanSchema } from "../../contracts/src/plan.js";
import { createValidator } from "../../contracts/src/validation.js";

const source = { x: 0, y: 0, depth_z: 0 };
const validateAction = createValidator(ActionSchema);
const validatePlan = createValidator(PlanSchema);

const actions = [
  { action: "启动" },
  { action: "添加", source, volume_ml: 0.1, target_tube: 0 },
  { action: "滴加", source, volume_ml: 0.1, target_tube: 0, post_clean_count: 0 },
  {
    action: "滴定", source, volume_ml: 0.1, target_tube: 0,
    vision_project_id: "00000000-0000-4000-8000-000000000001", vision_project_version: 1,
  },
  { action: "清洗", cycles: 1 },
  { action: "加水", volume_ml: 0.1, target_tube: 0 },
  { action: "UV", volume_ml: 0.1 },
  { action: "振荡", cycles: 1 },
  { action: "等待", seconds: 0.001 },
];

describe("计划对象结构", () => {
  it.each(actions)("接收 $action 的明确字段", (action) => {
    expect(validateAction(action).valid).toBe(true);
  });

  it.each([
    { action: "UV", volume_ml: "0.1" },
    { action: "清洗", cycles: true },
    { action: "振荡", cycles: 1.5 },
    { action: "等待", seconds: 0 },
    { action: "UV", volume_ml: Infinity },
    { action: "UV", volume_ml: 0.1, target_tube: 0 },
    { action: "添加", source: { ...source, position: "legacy" }, volume_ml: 0.1, target_tube: 0 },
    ["添加", 0, 0, 0, 0.1, 0, 0],
  ])("拒绝错误类型、未知字段或旧数组 %#", (input) => {
    expect(validateAction(input).valid).toBe(false);
  });

  it("结构层保留配置提高资源上限的空间", () => {
    expect(validateAction({ action: "清洗", cycles: 10_001 }).valid).toBe(true);
    expect(validateAction({ action: "振荡", cycles: 10_001 }).valid).toBe(true);
    expect(validateAction({ action: "等待", seconds: 86_401 }).valid).toBe(true);
    expect(validateAction({ action: "添加", source, volume_ml: 0.1, target_tube: 0, post_clean_count: 10_001 }).valid).toBe(true);
    expect(validatePlan({ move_list: Array.from({ length: 1_001 }, () => ({ action: "等待", seconds: 1 })) }).valid).toBe(true);
  });

  it("液量声明区分省略、空对象、已知零和非法键", () => {
    const move_list = [{ action: "等待", seconds: 1 }];
    expect(validatePlan({ move_list }).valid).toBe(true);
    expect(validatePlan({ move_list, initial_volumes_ml: {} }).valid).toBe(true);
    expect(validatePlan({ move_list, initial_volumes_ml: { "0": 0 } }).valid).toBe(true);
    expect(validatePlan({ move_list, initial_volumes_ml: { "01": 0 } }).valid).toBe(false);
    expect(validatePlan({ move_list, initial_volumes_ml: null }).valid).toBe(false);
    expect(validatePlan({ move_list: [] }).valid).toBe(false);
  });
});
