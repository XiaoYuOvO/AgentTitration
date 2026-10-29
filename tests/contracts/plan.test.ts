import { describe, expect, it } from "vitest";
import { ActionType, ActionSchema, PlanSchema, getActionTypeLabel, tryParseActionType } from "../../contracts/src/plan.js";
import { createValidator } from "../../contracts/src/validation.js";

const source = { x: 0, y: 0, depth_z: 0 };
const validateAction = createValidator(ActionSchema);
const validatePlan = createValidator(PlanSchema);

const actions = [
  { action: "start" },
  { action: "add", source, volume_ml: 0.1, target_tube: 0 },
  { action: "dropwise", source, volume_ml: 0.1, target_tube: 0, post_clean_count: 0 },
  {
    action: "titrate", source, volume_ml: 0.1, target_tube: 0,
    vision_project_id: "00000000-0000-4000-8000-000000000001", vision_project_version: 1,
  },
  { action: "clean", cycles: 1 },
  { action: "water", volume_ml: 0.1, target_tube: 0 },
  { action: "uv", volume_ml: 0.1 },
  { action: "shake", cycles: 1 },
  { action: "wait", seconds: 0.001 },
];

describe("计划对象结构", () => {
  it("动作值使用英文，中文名称独立于序列化", () => {
    expect(Object.values(ActionType)).toEqual(["start", "add", "dropwise", "titrate", "clean", "water", "uv", "shake", "wait"]);
    expect(Object.values(ActionType).map(getActionTypeLabel)).toEqual(["启动", "添加", "滴加", "滴定", "清洗", "加水", "UV", "振荡", "等待"]);
    expect(tryParseActionType("wait")).toBe(ActionType.Wait);
    expect(tryParseActionType("等待")).toBeUndefined();
    expect(validateAction({ action: "等待", seconds: 1 }).valid).toBe(false);
  });

  it.each(actions)("接收 $action 的明确字段", (action) => {
    expect(validateAction(action).valid).toBe(true);
  });

  it.each([
    { action: "uv", volume_ml: "0.1" },
    { action: "clean", cycles: true },
    { action: "shake", cycles: 1.5 },
    { action: "wait", seconds: 0 },
    { action: "uv", volume_ml: Infinity },
    { action: "uv", volume_ml: 0.1, target_tube: 0 },
    { action: "add", source: { ...source, position: "legacy" }, volume_ml: 0.1, target_tube: 0 },
    ["添加", 0, 0, 0, 0.1, 0, 0],
  ])("拒绝错误类型、未知字段或旧数组 %#", (input) => {
    expect(validateAction(input).valid).toBe(false);
  });

  it("结构层保留配置提高资源上限的空间", () => {
    expect(validateAction({ action: "clean", cycles: 10_001 }).valid).toBe(true);
    expect(validateAction({ action: "shake", cycles: 10_001 }).valid).toBe(true);
    expect(validateAction({ action: "wait", seconds: 86_401 }).valid).toBe(true);
    expect(validateAction({ action: "add", source, volume_ml: 0.1, target_tube: 0, post_clean_count: 10_001 }).valid).toBe(true);
    expect(validatePlan({ move_list: Array.from({ length: 1_001 }, () => ({ action: "wait", seconds: 1 })) }).valid).toBe(true);
  });

  it("液量声明区分省略、空对象、已知零和非法键", () => {
    const move_list = [{ action: "wait", seconds: 1 }];
    expect(validatePlan({ move_list }).valid).toBe(true);
    expect(validatePlan({ move_list, initial_volumes_ml: {} }).valid).toBe(true);
    expect(validatePlan({ move_list, initial_volumes_ml: { "0": 0 } }).valid).toBe(true);
    expect(validatePlan({ move_list, initial_volumes_ml: { "01": 0 } }).valid).toBe(false);
    expect(validatePlan({ move_list, initial_volumes_ml: null }).valid).toBe(false);
    expect(validatePlan({ move_list: [] }).valid).toBe(false);
  });
});
