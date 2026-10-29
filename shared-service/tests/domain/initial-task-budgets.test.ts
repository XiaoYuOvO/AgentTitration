import { ActionType } from "../../../contracts/src/plan.js";
import { describe, expect, it } from "vitest";
import type { Plan } from "../../../contracts/src/plan.js";
import type { PlanAnalysis } from "../../../contracts/src/plan-analysis.js";
import { TaskBudgetSchema } from "../../../contracts/src/simulation-task.js";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { buildInitialTaskBudgets } from "../../src/domain/initial-task-budgets.js";
import { analyzeSimulationPlan } from "../../src/domain/plan-analysis.js";
import { remainingBudgetSteps } from "../../src/domain/dose-allowance.js";
import { createSimulationSnapshot } from "../../src/infrastructure/simulation/snapshot-fixture.js";
import { fixtureId } from "../fixtures/action-context.js";

const snapshot = createSimulationSnapshot(), limits = createDefaultPlanLimits();
const validateBudget = createValidator(TaskBudgetSchema);
const wait: Plan = { move_list: [{ action: ActionType.Wait, seconds: 1 }] };
function analyze(plan: Plan): PlanAnalysis {
  const result = analyzeSimulationPlan(plan, snapshot, limits);
  if (!result.valid) throw new Error(JSON.stringify(result.issues));
  return result.value;
}
function identity(analysis: PlanAnalysis): string[] {
  return analysis.fixed_plan.move_list.map((_, index) => fixtureId(8000 + index));
}
function freeze(value: object): void {
  for (const child of Object.values(value)) if (child !== null && typeof child === "object") freeze(child);
  Object.freeze(value);
}

describe("逐动作初始输送预算", () => {
  it("覆盖 5 类液体动作，保留原下标、身份与各自标定", () => {
    const source = { x: 0, y: 0, depth_z: 0 };
    const analysis = analyze({ move_list: [
      { action: ActionType.Start }, { action: ActionType.Add, source, volume_ml: 0.1, target_tube: 0 },
      { action: ActionType.Dropwise, source, volume_ml: 0.1, target_tube: 0 },
      { action: ActionType.Titrate, source, volume_ml: 0.1, target_tube: 0, vision_project_id: fixtureId(501), vision_project_version: 1 },
      { action: ActionType.Clean, cycles: 1 }, { action: ActionType.Water, volume_ml: 0.1, target_tube: 0 },
      { action: ActionType.Uv, volume_ml: 0.1 }, { action: ActionType.Shake, cycles: 1 }, { action: ActionType.Wait, seconds: 1 },
    ], initial_volumes_ml: { "0": 0 } });
    const ids = identity(analysis), budgets = buildInitialTaskBudgets(analysis, ids);
    expect(budgets.map((item) => item.action_index)).toEqual([1, 2, 3, 5, 6]);
    expect(budgets.map((item) => item.action_id)).toEqual([ids[1], ids[2], ids[3], ids[5], ids[6]]);
    expect(budgets.map((item) => item.calibration_id)).toEqual([
      snapshot.calibrations.SYRINGE.calibration_id, snapshot.calibrations.SYRINGE.calibration_id,
      snapshot.calibrations.SYRINGE.calibration_id, snapshot.calibrations.SYRINGE.calibration_id,
      snapshot.calibrations.UV.calibration_id,
    ]);
    for (const budget of budgets) {
      expect(validateBudget(budget).valid).toBe(true);
      expect(budget).toMatchObject({ budget_nl: "100000", used_steps: "0", reserved_steps: "0", calibration_version: 1 });
    }
    expect(analysis.target_totals[0]?.planned_nl).toBe("400000");
  });
  it("固定量和滴定保留请求纳升，不用名义量替换预算", () => {
    const source = { x: 0, y: 0, depth_z: 0 };
    const analysis = analyze({ move_list: [
      { action: ActionType.Add, source, volume_ml: 0.000049, target_tube: 0 },
      { action: ActionType.Titrate, source, volume_ml: 0.000049, target_tube: 0, vision_project_id: fixtureId(501), vision_project_version: 1 },
      { action: ActionType.Titrate, source, volume_ml: 0.000049, target_tube: 0, vision_project_id: fixtureId(501), vision_project_version: 1 },
      { action: ActionType.Uv, volume_ml: 0.000018 },
    ], initial_volumes_ml: { "0": 0 } });
    expect(analysis.liquid_actions[0]?.nominal_volume_nl).toEqual({ numerator: "5000000", denominator: "200000" });
    const budgets = buildInitialTaskBudgets(analysis, identity(analysis));
    expect(budgets.map((item) => item.budget_nl)).toEqual(["49", "49", "49", "18"]);
    expect(budgets).toHaveLength(4);
    expect(remainingBudgetSteps(BigInt(budgets[3]!.budget_nl), 0n, 0n, snapshot.calibrations.UV)).toBe(1n);
  });
  it("超过安全整数的请求文本保持精度", () => {
    const analysis = analyze({ move_list: [{ action: ActionType.Uv, volume_ml: 1e20 }] });
    const budgets = buildInitialTaskBudgets(analysis, identity(analysis));
    expect(budgets[0]?.budget_nl).toBe((10n ** 26n).toString());
    expect(validateBudget(budgets[0]).valid).toBe(true);
  });
  it("无液体动作得到独立空数组", () => {
    const analysis = analyze(wait), ids = identity(analysis);
    const one = buildInitialTaskBudgets(analysis, ids), two = buildInitialTaskBudgets(analysis, ids);
    expect(one).toEqual([]);
    expect(one).not.toBe(two);
  });
  it.each([{ ids: [] }, { ids: ["bad"] }, { ids: [fixtureId(1), fixtureId(2)] }])("拒绝不匹配的动作身份 %j", ({ ids }) => {
    expect(() => buildInitialTaskBudgets(analyze(wait), ids)).toThrow("初始预算动作身份无效。");
  });
  it("拒绝重复 UUID，即使其下标不生成预算", () => {
    const analysis = analyze({ move_list: [wait.move_list[0]!, wait.move_list[0]!] });
    expect(() => buildInitialTaskBudgets(analysis, [fixtureId(1), fixtureId(1)])).toThrow("初始预算动作身份无效。");
  });
  it("冻结输入后返回新条目，修改输出不改变分析或其他结果", () => {
    const analysis = analyze({ move_list: [{ action: ActionType.Uv, volume_ml: 0.000018 }] }), ids = identity(analysis);
    const before = structuredClone(analysis);
    freeze(analysis); freeze(ids);
    const first = buildInitialTaskBudgets(analysis, ids), second = buildInitialTaskBudgets(analysis, ids);
    expect(first).toEqual(second);
    expect(first[0]).not.toBe(second[0]);
    const mutable = validateBudget(first[0]);
    if (!mutable.valid) throw new Error("预算结构无效。");
    mutable.value.budget_nl = "99";
    expect(second[0]?.budget_nl).toBe("18");
    expect(analysis).toEqual(before);
  });
});
