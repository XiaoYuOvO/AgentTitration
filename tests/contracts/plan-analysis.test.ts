import { describe, expect, it } from "vitest";
import { PlanAnalysisResultSchema, PlanAnalysisSchema, PlanIssueSchema, TaskAcceptanceContextSchema } from "../../contracts/src/plan-analysis.js";
import { createValidator } from "../../contracts/src/validation.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const issue = createValidator(PlanIssueSchema), analysis = createValidator(PlanAnalysisSchema);
const result = createValidator(PlanAnalysisResultSchema), context = createValidator(TaskAcceptanceContextSchema);
const empty = { fixed_plan: { move_list: [{ action: "wait", seconds: 1 }], initial_volumes_ml: {} }, liquid_actions: [],
  wait_actions: [{ action_index: 0, duration_ms: "1000" }], target_totals: [] };
const uv = { action: "uv", action_index: 0, pump: "UV", source_id: id(44), batch_id: null, target_tube: null,
  requested_nl: "18", total_steps: "1", nominal_volume_nl: { numerator: "3500000", denominator: "200000" },
  calibration_id: id(73), calibration_version: 1 };
const accepted = { task_id: id(1), action_ids: [id(2)], commit_id: id(3),
  correlation: { task_id: id(1), operation_id: id(4), purpose: "mcp" }, now_ms: 1000 };

describe("计划分析闭合模型", () => {
  it("区分完整成功与非空错误数组", () => {
    expect(result({ valid: true, value: empty }).valid).toBe(true);
    const failure = { valid: false, issues: [{ path: "/move_list", code: "OUT_OF_RANGE", message: "动作数超过上限。" }] };
    expect(result(failure).valid).toBe(true);
    expect(result({ valid: false, issues: [] }).valid).toBe(false);
    expect(result({ ...failure, value: empty }).valid).toBe(false);
    expect(result({ valid: true, value: empty, issues: [] }).valid).toBe(false);
  });
  it.each(["INVALID_ACTION_ORDER", "INVALID_REFERENCE", "INVALID_PRECISION", "OUT_OF_RANGE", "MISSING_INITIAL_VOLUME",
    "CAPACITY_EXCEEDED", "ZERO_STEPS", "INSUFFICIENT_STEPS"])("保存 %s 原路径与精确修正信息", (code) => {
    expect(issue({ path: "/move_list/0/volume_ml", code, message: "液量无效。", action_index: 0, target_tube: 0,
      minimum_request_nl: "25", maximum_portions: "9" }).valid).toBe(true);
  });
  it("拒绝未知错误字段、空路径和非规范修正量", () => {
    const value = { path: "/move_list", code: "ZERO_STEPS", message: "不足 1 脉冲。" };
    for (const invalid of [{ ...value, path: "" }, { ...value, code: "UNKNOWN" }, { ...value, details: null },
      { ...value, minimum_request_nl: "0" }, { ...value, maximum_portions: "01" }, { ...value, action_index: -1 }]) {
      expect(issue(invalid).valid).toBe(false);
    }
  });
  it("按动作区分泵、批次和目标，保留精确比例", () => {
    expect(analysis({ ...empty, liquid_actions: [uv] }).valid).toBe(true);
    expect(analysis({ ...empty, liquid_actions: [{ ...uv, action: "water", pump: "SYRINGE", target_tube: 0 }] }).valid).toBe(true);
    expect(analysis({ ...empty, liquid_actions: [{ ...uv, action: "titrate", pump: "SYRINGE", batch_id: id(51), target_tube: 0 }] }).valid).toBe(true);
    for (const invalid of [{ ...uv, target_tube: 0 }, { ...uv, pump: "WATER" },
      { ...uv, action: "add", pump: "SYRINGE", target_tube: 0 },
      { ...uv, nominal_volume_nl: { numerator: "-1", denominator: "2" } },
      { ...uv, nominal_volume_nl: { numerator: "1", denominator: "2", extra: true } }]) {
      expect(analysis({ ...empty, liquid_actions: [invalid] }).valid).toBe(false);
    }
    expect(analysis({ ...empty, wait_actions: [{ action_index: 0, duration_ms: 1000 }] }).valid).toBe(false);
    expect(analysis({ ...empty, target_totals: [{ tube_id: 0, capacity_nl: "3", initial_nl: "0", planned_nl: "1", maximum_nl: "1" }] }).valid).toBe(true);
    expect(analysis({ ...empty, extra: true }).valid).toBe(false);
  });
});

describe("受理上下文", () => {
  it.each([-62_167_219_200_000, 253_402_300_799_999])("保留四位年份边界 %s", (now_ms) => {
    expect(context({ ...accepted, now_ms }).valid).toBe(true);
  });
  it.each([-62_167_219_200_001, 253_402_300_800_000, 0.5, Infinity, NaN, "1000"])("拒绝无效注入时间 %s", (now_ms) => {
    expect(context({ ...accepted, now_ms }).valid).toBe(false);
  });
  it("要求唯一动作身份与受理关联字段", () => {
    expect(context(accepted).valid).toBe(true);
    for (const invalid of [{ ...accepted, action_ids: [id(2), id(2)] }, { ...accepted, task_id: "bad" },
      { ...accepted, action_ids: [] }, { ...accepted, correlation: { task_id: id(1) } },
      { ...accepted, correlation: { ...accepted.correlation, unit_id: id(5) } }, { ...accepted, extra: true }]) {
      expect(context(invalid).valid).toBe(false);
    }
  });
});
