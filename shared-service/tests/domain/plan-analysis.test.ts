import { ActionType } from "../../../contracts/src/plan.js";
import { SimulationSnapshotVariant } from "../../src/infrastructure/simulation/snapshot-fixture.js";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import { describe, expect, it } from "vitest";
import type { DeepReadonly } from "../../../contracts/src/common.js";
import { PlanSchema } from "../../../contracts/src/plan.js";
import type { ActionOf, Plan } from "../../../contracts/src/plan.js";
import { PlanAnalysisResultSchema } from "../../../contracts/src/plan-analysis.js";
import type { PlanAnalysis, PlanAnalysisResult, PlanIssue } from "../../../contracts/src/plan-analysis.js";
import { SimulationSnapshotSchema } from "../../../contracts/src/simulation-snapshot.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import type { PlanLimits } from "../../../contracts/src/snapshot-validation.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { analyzeSimulationPlan } from "../../src/domain/plan-analysis.js";
import { createSimulationSnapshot } from "../../src/infrastructure/simulation/snapshot-fixture.js";

const snapshot = createSimulationSnapshot(), limits = createDefaultPlanLimits();
const checkPlan = createValidator(PlanSchema), checkSnapshot = createValidator(SimulationSnapshotSchema);
const checkResult = createValidator(PlanAnalysisResultSchema);
const id = (value: number): string => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const wait = (seconds = 0.001): ActionOf<ActionType.Wait> => ({ action: ActionType.Wait, seconds });
function add(volume_ml = 0.1, target_tube = 0): ActionOf<ActionType.Add> {
  return { action: ActionType.Add, source: { x: 0, y: 0, depth_z: 0 }, volume_ml, target_tube };
}
function drop(volume_ml: number): ActionOf<ActionType.Dropwise> { return { ...add(volume_ml), action: ActionType.Dropwise }; }
function titrate(volume_ml: number): ActionOf<ActionType.Titrate> {
  return { ...add(volume_ml), action: ActionType.Titrate, vision_project_id: id(501), vision_project_version: 99 };
}
function run(plan: DeepReadonly<Plan>, selected = snapshot, bounds = limits): PlanAnalysisResult {
  expect(checkPlan(plan).valid).toBe(true);
  expect(checkSnapshot(selected).valid).toBe(true);
  const result = analyzeSimulationPlan(plan, selected, bounds);
  expect(checkResult(result).valid).toBe(true);
  return result;
}
function good(plan: DeepReadonly<Plan>, selected = snapshot, bounds = limits): PlanAnalysis {
  const result = run(plan, selected, bounds);
  if (!result.valid) throw new Error(JSON.stringify(result.issues));
  return result.value;
}
function bad(plan: DeepReadonly<Plan>, selected = snapshot, bounds = limits): readonly PlanIssue[] {
  const result = run(plan, selected, bounds);
  if (result.valid) throw new Error("预期静态分析错误。");
  expect("value" in result).toBe(false);
  return result.issues;
}
function first<T>(values: readonly T[]): T {
  const value = values[0]; if (value === undefined) throw new Error("缺少预期分析项。"); return value;
}
function targets(rows: readonly { tube_id: number; capacity_ml: number }[], selected = snapshot): SimulationSnapshot {
  const original = first(selected.layout.targets);
  return { ...selected, layout: { ...selected.layout, targets: rows.map((row) => ({ ...original, ...row })) } };
}
function zProfile(direction: 1 | -1): SimulationSnapshot {
  return { ...snapshot, resource_profiles: { ...snapshot.resource_profiles, Z: { ...snapshot.resource_profiles.Z,
    direction, logic_to_steps: { numerator: "1", denominator: "1" },
    min_position: direction === 1 ? 0 : -2, max_position: direction === 1 ? 2 : 0,
  } } };
}
function freeze(value: object): void {
  for (const child of Object.values(value)) if (child !== null && typeof child === "object") freeze(child);
  Object.freeze(value);
}
const at = (path: string, code: string, fields: Partial<PlanIssue> = {}) => expect.objectContaining({ path, code, ...fields });

describe("9类动作静态计划分析", () => {
  it("覆盖9类动作并输出闭合精确量、等待和容量汇总", () => {
    const plan: Plan = { move_list: [{ action: ActionType.Start }, add(), drop(0.1), titrate(0.1), { action: ActionType.Clean, cycles: 1 },
      { action: ActionType.Water, volume_ml: 0.1, target_tube: 0 }, { action: ActionType.Uv, volume_ml: 0.1 },
      { action: ActionType.Shake, cycles: 2 }, wait(0.029)], initial_volumes_ml: { "0": 0 } };
    const value = good(plan);
    expect(value.liquid_actions.map((item) => [item.action_index, item.action, item.pump]))
      .toEqual([[1, "add", "SYRINGE"], [2, "dropwise", "SYRINGE"], [3, "titrate", "SYRINGE"], [5, "water", "SYRINGE"], [6, "uv", "UV"]]);
    expect(first(value.liquid_actions)).toEqual({ action_index: 1, action: "add", pump: "SYRINGE", source_id: id(41), batch_id: id(51),
      target_tube: 0, requested_nl: "100000", total_steps: "4000", nominal_volume_nl: { numerator: "20000000000", denominator: "200000" },
      calibration_id: id(71), calibration_version: 1 });
    expect(value.wait_actions).toEqual([{ action_index: 8, duration_ms: "29" }]);
    expect(value.target_totals).toEqual([{ tube_id: 0, capacity_nl: "3000000", initial_nl: "0", planned_nl: "400000", maximum_nl: "400000" }]);
    expect(value.fixed_plan.move_list.filter((item) => "post_clean_count" in item).map((item) => item.post_clean_count)).toEqual([0, 0, 0]);
  });
  it("填入缺省值并隔离原动作、来源、数组与液量声明", () => {
    const action = add(), input = { move_list: [action], initial_volumes_ml: { "0": 0 } };
    const value = good(input);
    action.source.x = 1; action.volume_ml = 1; input.move_list.push(add()); input.initial_volumes_ml["0"] = 1;
    expect(value.fixed_plan.move_list).toEqual([{ ...add(), post_clean_count: 0 }]);
    expect(value.fixed_plan.initial_volumes_ml).toEqual({ "0": 0 });
    expect(good({ move_list: [wait()] }).fixed_plan.initial_volumes_ml).toEqual({});
  });
  it("保留显式后置次数，不补入启动或其他动作", () => {
    const value = good({ move_list: [{ ...add(), post_clean_count: 2 }], initial_volumes_ml: { "0": 0 } });
    expect(value.fixed_plan.move_list).toEqual([{ ...add(), post_clean_count: 2 }]);
    expect(value.fixed_plan.move_list).toHaveLength(1);
  });
  it.each([
    { moves: [wait(), { action: ActionType.Start }] }, { moves: [{ action: ActionType.Start }, wait(), { action: ActionType.Start }] },
  ] satisfies { moves: Plan["move_list"] }[])("启动只允许出现在首条：%j", ({ moves }) => {
    const index = moves.length - 1;
    expect(bad({ move_list: moves })).toEqual([at(`/move_list/${index}/action`, "INVALID_ACTION_ORDER", { action_index: index })]);
  });
  it("动作数上限检查仍汇总独立字段错误", () => {
    const bounds = { ...limits, max_actions: 1 };
    expect(bad({ move_list: [wait(), wait(0.0001)] }, snapshot, bounds)).toEqual([
      at("/move_list", "OUT_OF_RANGE"), at("/move_list/1/seconds", "INVALID_PRECISION", { action_index: 1 }),
    ]);
  });
  it("次数与每条等待允许等于自定义上限，不设置总时长门槛", () => {
    const bounds: PlanLimits = { max_actions: 5, max_count: 2, max_wait_ms: 2 };
    const selected = { ...snapshot, actions: { ...snapshot.actions, dropwise_portions: 2 } };
    const value = good({ move_list: [{ action: ActionType.Clean, cycles: 2 }, { action: ActionType.Shake, cycles: 2 },
      { ...add(), post_clean_count: 2 }, wait(0.002), wait(0.002)], initial_volumes_ml: { "0": 0 } }, selected, bounds);
    expect(value.wait_actions).toEqual([{ action_index: 3, duration_ms: "2" }, { action_index: 4, duration_ms: "2" }]);
    expect(bad({ move_list: [{ action: ActionType.Clean, cycles: 3 }, { action: ActionType.Shake, cycles: 3 },
      { ...add(), post_clean_count: 3 }, wait(0.003)], initial_volumes_ml: { "0": 0 } }, selected, bounds))
      .toEqual([at("/move_list/0/cycles", "OUT_OF_RANGE"), at("/move_list/1/cycles", "OUT_OF_RANGE"),
        at("/move_list/2/post_clean_count", "OUT_OF_RANGE"), at("/move_list/3/seconds", "OUT_OF_RANGE")]);
  });
  it.each([[0.001, "1"], [0.029, "29"], [1.001, "1001"], [86400, "86400000"]] as const)("等待%s秒精确转为文本%s毫秒", (seconds, duration_ms) => {
    expect(good({ move_list: [wait(seconds)] }).wait_actions).toEqual([{ action_index: 0, duration_ms }]);
  });
  it.each([[0.0001, "INVALID_PRECISION"], [86400.001, "OUT_OF_RANGE"], [1e30, "OUT_OF_RANGE"]] as const)("拒绝等待%s的步长或上限", (seconds, code) => {
    expect(bad({ move_list: [wait(seconds)] })).toEqual([at("/move_list/0/seconds", code, { action_index: 0 })]);
  });
  it("动作体积精度、初始零值与安全整数之外的量化分开处理", () => {
    expect(bad({ move_list: [add(0.0000001)], initial_volumes_ml: { "0": 0 } }))
      .toEqual([at("/move_list/0/volume_ml", "INVALID_PRECISION")]);
    const value = good({ move_list: [{ action: ActionType.Uv, volume_ml: 1e20 }] });
    const liquid = first(value.liquid_actions), requested = 10n ** 26n;
    expect(liquid.requested_nl).toBe(requested.toString());
    expect(liquid.total_steps).toBe((requested * 2n / 35n).toString());
    expect(BigInt(liquid.total_steps) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
  });
  it.each([1, 24])("针筒%s纳升零步时返回25纳升最小请求", (requested_nl) => {
    expect(bad({ move_list: [add(requested_nl / 1_000_000)], initial_volumes_ml: { "0": 0 } }))
      .toEqual([at("/move_list/0/volume_ml", "ZERO_STEPS", { minimum_request_nl: "25", action_index: 0 })]);
  });
  it("SYRINGE的25纳升边界与UV的18纳升边界采用各自完整标定", () => {
    expect(first(good({ move_list: [add(0.000025)], initial_volumes_ml: { "0": 0 } }).liquid_actions).total_steps).toBe("1");
    expect(bad({ move_list: [{ action: ActionType.Uv, volume_ml: 0.000017 }] }))
      .toEqual([at("/move_list/0/volume_ml", "ZERO_STEPS", { minimum_request_nl: "18" })]);
    const uv = first(good({ move_list: [{ action: ActionType.Uv, volume_ml: 0.000018 }] }).liquid_actions);
    expect(uv).toMatchObject({ pump: "UV", source_id: id(44), batch_id: null, target_tube: null,
      requested_nl: "18", total_steps: "1", nominal_volume_nl: { numerator: "3500000", denominator: "200000" }, calibration_id: id(73) });
  });
  it("加水使用valve_water入口与SYRINGE标定", () => {
    const selected = { ...snapshot, bindings: { ...snapshot.bindings, water_pump: id(44) } };
    expect(bad({ move_list: [{ action: ActionType.Water, volume_ml: 0.000018, target_tube: 0 }], initial_volumes_ml: { "0": 0 } }, selected))
      .toEqual([at("/move_list/0/volume_ml", "ZERO_STEPS", { minimum_request_nl: "25" })]);
    expect(first(good({ move_list: [{ action: ActionType.Water, volume_ml: 0.000025, target_tube: 0 }], initial_volumes_ml: { "0": 0 } }, selected).liquid_actions))
      .toMatchObject({ source_id: id(43), pump: "SYRINGE", calibration_id: id(71), total_steps: "1" });
  });
  it("入口可绑定活跃网格来源并保留各自批次", () => {
    const selected = { ...snapshot, bindings: { ...snapshot.bindings, valve_water: id(41), uv_pump: id(42) } };
    const value = good({ move_list: [{ action: ActionType.Water, volume_ml: 0.000025, target_tube: 0 }, { action: ActionType.Uv, volume_ml: 0.000018 }],
      initial_volumes_ml: { "0": 0 } }, selected);
    expect(value.liquid_actions.map((item) => [item.source_id, item.batch_id, item.pump, item.target_tube]))
      .toEqual([[id(41), id(51), "SYRINGE", 0], [id(42), id(52), "UV", null]]);
    expect(first(value.target_totals).planned_nl).toBe("25");
  });
  it.each([[0.000024, "0"], [0.000249, "9"]] as const)("滴加%s毫升不自动减少10份，报告最大份数%s", (volume_ml, maximum_portions) => {
    const issues = bad({ move_list: [drop(volume_ml)], initial_volumes_ml: { "0": 0 } });
    expect(issues).toContainEqual(at("/move_list/0/volume_ml", "INSUFFICIENT_STEPS", { maximum_portions }));
    if (maximum_portions === "0") expect(issues).toContainEqual(at("/move_list/0/volume_ml", "ZERO_STEPS", { minimum_request_nl: "25" }));
    else expect(issues).toHaveLength(1);
  });
  it("滴加10步正好通过，只返回总步数而不展开份或批次", () => {
    const value = good({ move_list: [drop(0.00025)], initial_volumes_ml: { "0": 0 } });
    expect(first(value.liquid_actions)).toMatchObject({ total_steps: "10", requested_nl: "250" });
    expect("portions" in first(value.liquid_actions)).toBe(false);
    const large = good({ move_list: [add(6)], initial_volumes_ml: { "0": 0 } }, createSimulationSnapshot(SimulationSnapshotVariant.LargeTarget));
    expect(first(large.liquid_actions)).toMatchObject({ requested_nl: "6000000", total_steps: "240000" });
  });
  it("同格位停用历史不抢先解析，批次取活跃新容器", () => {
    const original = first(snapshot.sources.filter((item) => item.kind === SourceContainerKind.Grid));
    const selected = { ...snapshot, sources: [...snapshot.sources.map((item) => item.source_id === original.source_id ? { ...item, active: false } : item),
      { ...original, source_id: id(141), batch_id: id(151) }] };
    expect(first(good({ move_list: [add()], initial_volumes_ml: { "0": 0 } }, selected).liquid_actions))
      .toMatchObject({ source_id: id(141), batch_id: id(151) });
    const inactive = { ...snapshot, sources: snapshot.sources.map((item) => item.source_id === original.source_id ? { ...item, active: false } : item) };
    expect(bad({ move_list: [add()], initial_volumes_ml: { "0": 0 } }, inactive)).toEqual([at("/move_list/0/source", "INVALID_REFERENCE")]);
    expect(bad({ move_list: [{ ...add(), source: { x: 99, y: 99, depth_z: 0 } }], initial_volumes_ml: { "0": 0 } }))
      .toEqual([at("/move_list/0/source", "INVALID_REFERENCE")]);
  });
  it("正确孔索引缺少液面依据时保留孔位并指出下针字段", () => {
    const result = run({ move_list: [{ ...add(), source: { x: 0, y: 0, immersion_mm: 1 } }], initial_volumes_ml: { "0": 0 } });
    expect(result).toMatchObject({ valid: false, issues: [{ path: "/move_list/0/source/immersion_mm",
      message: expect.stringMatching(/已找到来源孔.*液面.*depth_z/) }] });
  });
  it.each([[0, null], [0.000001, "ZERO_STEPS"], [0.000005, null], [0.0000001, "INVALID_PRECISION"]] as const)("来源深度%s检查零值和6位精度", (depth_z, code) => {
    const plan = { move_list: [{ ...add(), source: { x: 0, y: 0, depth_z } }], initial_volumes_ml: { "0": 0 } };
    if (code === null) expect(good(plan).liquid_actions).toHaveLength(1);
    else expect(bad(plan)).toEqual([at("/move_list/0/source/depth_z", code, { action_index: 0 })]);
  });
  it.each([1, -1] as const)("来源Z方向%s包含行程端点，超出量化目标报错", (direction) => {
    const selected = zProfile(direction);
    expect(good({ move_list: [{ ...add(), source: { x: 0, y: 0, depth_z: 2 } }], initial_volumes_ml: { "0": 0 } }, selected).liquid_actions).toHaveLength(1);
    expect(bad({ move_list: [{ ...add(), source: { x: 0, y: 0, depth_z: 2.5 } }], initial_volumes_ml: { "0": 0 } }, selected))
      .toEqual([at("/move_list/0/source/depth_z", "OUT_OF_RANGE")]);
  });
  it("缺失初始声明不补0，未知目标不伪造声明错误", () => {
    const tiny = targets([{ tube_id: 0, capacity_ml: 0.000025 }]);
    expect(bad({ move_list: [add(1), add(1)] }, tiny))
      .toEqual([at("/initial_volumes_ml/0", "MISSING_INITIAL_VOLUME", { target_tube: 0 })]);
    expect(bad({ move_list: [add(1, 9)] })).toEqual([at("/move_list/0/target_tube", "INVALID_REFERENCE", { target_tube: 9 })]);
  });
  it("额外声明全部检查，初始超容只定位原声明", () => {
    expect(bad({ move_list: [wait()], initial_volumes_ml: { "0": 3.000001 } }))
      .toEqual([at("/initial_volumes_ml/0", "CAPACITY_EXCEEDED", { target_tube: 0 })]);
    expect(bad({ move_list: [wait()], initial_volumes_ml: { "0": 0.0000001, "9": 0 } })).toEqual([
      at("/initial_volumes_ml/0", "INVALID_PRECISION"), at("/initial_volumes_ml/9", "INVALID_REFERENCE"),
    ]);
    expect(bad({ move_list: [wait()], initial_volumes_ml: { "9": 0.0000001 } })).toEqual([
      at("/initial_volumes_ml/9", "INVALID_PRECISION"), at("/initial_volumes_ml/9", "INVALID_REFERENCE"),
    ]);
  });
  it("超安全整数管号键不转Number，不污染可选target_tube", () => {
    const selected = targets([{ tube_id: Number.MAX_SAFE_INTEGER, capacity_ml: 3 }]);
    const unknown = "9007199254740993";
    const issues = bad({ move_list: [wait()], initial_volumes_ml: { [String(Number.MAX_SAFE_INTEGER)]: 0, [unknown]: 0 } }, selected);
    expect(issues).toEqual([at(`/initial_volumes_ml/${unknown}`, "INVALID_REFERENCE")]);
    expect("target_tube" in first(issues)).toBe(false);
  });
  it("目标汇总遵循布局顺序，保留未用声明", () => {
    const selected = targets([{ tube_id: 10, capacity_ml: 3 }, { tube_id: 2, capacity_ml: 2 }, { tube_id: 0, capacity_ml: 3 }]);
    const value = good({ move_list: [{ action: ActionType.Water, volume_ml: 0.1, target_tube: 2 }], initial_volumes_ml: { "0": 0, "2": 0.2, "10": 0.1 } }, selected);
    expect(value.target_totals).toEqual([
      { tube_id: 10, capacity_nl: "3000000", initial_nl: "100000", planned_nl: "0", maximum_nl: "100000" },
      { tube_id: 2, capacity_nl: "2000000", initial_nl: "200000", planned_nl: "100000", maximum_nl: "300000" },
      { tube_id: 0, capacity_nl: "3000000", initial_nl: "0", planned_nl: "0", maximum_nl: "0" },
    ]);
  });
  it("容量按4类请求或完整预算累计，精确到1nl", () => {
    const moves = [add(0.8), titrate(1.2), { action: ActionType.Water, volume_ml: 0.5, target_tube: 0 } as const];
    expect(first(good({ move_list: moves, initial_volumes_ml: { "0": 0.5 } }).target_totals).maximum_nl).toBe("3000000");
    expect(bad({ move_list: moves, initial_volumes_ml: { "0": 0.500001 } }))
      .toEqual([at("/move_list", "CAPACITY_EXCEEDED", { target_tube: 0 })]);
    expect(bad({ move_list: [add(0.8), titrate(1.2), { action: ActionType.Water, volume_ml: 0.6, target_tube: 0 }], initial_volumes_ml: { "0": 0.5 } }))
      .toEqual([at("/move_list", "CAPACITY_EXCEEDED", { target_tube: 0 })]);
  });
  it("多个滴定预算全额相加，不减名义取整或复用余液", () => {
    expect(bad({ move_list: [titrate(2), titrate(2)], initial_volumes_ml: { "0": 0 } }))
      .toEqual([at("/move_list", "CAPACITY_EXCEEDED", { target_tube: 0 })]);
    expect(bad({ move_list: [add(0.000049)], initial_volumes_ml: { "0": 0 } }, targets([{ tube_id: 0, capacity_ml: 0.000025 }])))
      .toEqual([at("/move_list", "CAPACITY_EXCEEDED", { target_tube: 0 })]);
  });
  it("UV和清洗不增加目标计划液量", () => {
    const value = good({ move_list: [{ action: ActionType.Clean, cycles: 1 }, { action: ActionType.Uv, volume_ml: 100 }], initial_volumes_ml: { "0": 3 } });
    expect(value.target_totals).toEqual([{ tube_id: 0, capacity_nl: "3000000", initial_nl: "3000000", planned_nl: "0", maximum_nl: "3000000" }]);
    expect(good({ move_list: [wait()] }).target_totals).toEqual([]);
  });
  it("来源、深度和零步错误不屏蔽独立可计算的容量", () => {
    const issues = bad({ move_list: [{ ...add(0.000024), source: { x: 99, y: 0, depth_z: 0.0000001 } }], initial_volumes_ml: { "0": 0 } },
      targets([{ tube_id: 0, capacity_ml: 0.000001 }]));
    expect(issues).toEqual([at("/move_list/0/source", "INVALID_REFERENCE"), at("/move_list/0/source/depth_z", "INVALID_PRECISION"),
      at("/move_list/0/volume_ml", "ZERO_STEPS", { minimum_request_nl: "25" }), at("/move_list", "CAPACITY_EXCEEDED", { target_tube: 0 })]);
  });
  it("坏请求只跳过其目标累计，其他目标容量继续检查", () => {
    const selected = targets([{ tube_id: 0, capacity_ml: 1 }, { tube_id: 2, capacity_ml: 1 }]);
    expect(bad({ move_list: [add(2), add(0.0000001), add(2, 2)], initial_volumes_ml: { "0": 0, "2": 0 } }, selected))
      .toEqual([at("/move_list/1/volume_ml", "INVALID_PRECISION"), at("/move_list", "CAPACITY_EXCEEDED", { target_tube: 2 })]);
    expect(bad({ move_list: [add(2), add(2, 2)], initial_volumes_ml: { "0": 0.0000001, "2": 0 } }, selected))
      .toEqual([at("/initial_volumes_ml/0", "INVALID_PRECISION"), at("/move_list", "CAPACITY_EXCEEDED", { target_tube: 2 })]);
  });
  it("静态成功不要求真实参考或完整视觉项目资源", () => {
    const value = good({ move_list: [titrate(0.1)], initial_volumes_ml: { "0": 0 } }, createSimulationSnapshot(SimulationSnapshotVariant.NoReference));
    expect(first(value.liquid_actions).action).toBe("titrate");
    expect(first(value.fixed_plan.move_list)).toMatchObject({ vision_project_id: id(501), vision_project_version: 99 });
  });
  it("冻结全部输入后仍返回独立固定计划与稳定结果", () => {
    const input = { plan: { move_list: [add(), wait(0.029)], initial_volumes_ml: { "0": 0 } }, snapshot, limits };
    const before = structuredClone(input);
    freeze(input);
    const one = good(input.plan, input.snapshot, input.limits), two = good(input.plan, input.snapshot, input.limits);
    expect(one).toEqual(two);
    expect(one.fixed_plan).not.toBe(two.fixed_plan);
    expect(first(one.fixed_plan.move_list)).not.toBe(first(two.fixed_plan.move_list));
    expect(input).toEqual(before);
  });
});
