import type { DeepReadonly } from "../../../contracts/src/common.js";
import type { Plan } from "../../../contracts/src/plan.js";
import type { PlanAnalysis, PlanAnalysisResult, PlanIssue } from "../../../contracts/src/plan-analysis.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import type { PlanLimits } from "../../../contracts/src/snapshot-validation.js";
import { quantizeAxisPosition } from "./axis-quantization.js";
import { fillPlanDefaults } from "./fixed-plan.js";
import { NumericError, minimumRequestNl, nominalVolumeNl, quantizeVolumeNl, secondsToMs, volumeMlToNl } from "./numeric.js";

type LiquidAction = Extract<PlanAnalysis["fixed_plan"]["move_list"][number], { volume_ml: number }>;
type IssueFields = Pick<PlanIssue, "action_index" | "target_tube" | "minimum_request_nl" | "maximum_portions">;
type TargetState = {
  tube_id: number; capacity_nl: bigint; initial_nl: bigint | null;
  planned_nl: bigint; declared: boolean; invalid_volume: boolean;
};

export function analyzeSimulationPlan(
  plan: DeepReadonly<Plan>, snapshot: SimulationSnapshot, limits: PlanLimits,
): PlanAnalysisResult {
  const fixed_plan = fillPlanDefaults(plan), issues: PlanIssue[] = [];
  const liquid_actions: PlanAnalysis["liquid_actions"][number][] = [];
  const wait_actions: PlanAnalysis["wait_actions"][number][] = [];
  const target_totals: PlanAnalysis["target_totals"][number][] = [];
  const add = (path: string, code: PlanIssue["code"], message: string, fields: IssueFields = {}): void => {
    issues.push({ path, code, message, ...fields });
  };
  function volume(value: number, path: string, fields: IssueFields): bigint | null {
    try { return volumeMlToNl(value); }
    catch (error) {
      if (!(error instanceof NumericError)) throw error;
      add(path, "INVALID_PRECISION", "体积必须能精确转换为整数纳升。", fields);
      return null;
    }
  }
  function depth(value: number, path: string, action_index: number): void {
    const profile = snapshot.resource_profiles.Z;
    try {
      const steps = quantizeAxisPosition(value, profile.logic_to_steps, profile.direction).target_steps;
      if (value > 0 && steps === 0n) add(path, "ZERO_STEPS", "正下针深度量化后不足 1 脉冲。", { action_index });
      if (steps < BigInt(profile.min_position) || steps > BigInt(profile.max_position)) {
        add(path, "OUT_OF_RANGE", "来源下针目标超出 Z 行程。", { action_index });
      }
    } catch (error) {
      if (!(error instanceof NumericError)) throw error;
      add(path, "INVALID_PRECISION", "来源下针深度最多保留 6 位小数。", { action_index });
    }
  }
  const targets = new Map<string, TargetState>();
  for (const target of snapshot.layout.targets) {
    targets.set(String(target.tube_id), { tube_id: target.tube_id, capacity_nl: volumeMlToNl(target.capacity_ml),
      initial_nl: null, planned_nl: 0n, declared: false, invalid_volume: false });
  }
  for (const [key, value] of Object.entries(fixed_plan.initial_volumes_ml)) {
    const path = `/initial_volumes_ml/${key}`, target = targets.get(key);
    const fields: IssueFields = target === undefined ? {} : { target_tube: target.tube_id };
    const initial = volume(value, path, fields);
    if (target === undefined) add(path, "INVALID_REFERENCE", "液量声明的目标管不存在。", fields);
    else {
      target.declared = true;
      target.initial_nl = initial;
      if (initial !== null && initial > target.capacity_nl) add(path, "CAPACITY_EXCEEDED", "初始液量超过目标管容量。", fields);
    }
  }
  const sources = new Map(snapshot.sources.map((source) => [source.source_id, source] as const));
  const gridSources = new Map<string, Extract<SimulationSnapshot["sources"][number], { kind: "grid" }>>();
  for (const source of snapshot.sources) {
    if (source.active && source.kind === "grid") gridSources.set(`${source.grid.x},${source.grid.y}`, source);
  }
  const missing = new Set<number>();
  function analyzeLiquid(action: LiquidAction, action_index: number): void {
    const path = `/move_list/${action_index}`, fields = { action_index };
    const requested = volume(action.volume_ml, `${path}/volume_ml`, fields);
    let target: TargetState | undefined;
    if (action.action !== "UV") {
      target = targets.get(String(action.target_tube));
      const targetFields = { action_index, target_tube: action.target_tube };
      if (target === undefined) add(`${path}/target_tube`, "INVALID_REFERENCE", "目标管不存在。", targetFields);
      else {
        if (!target.declared && !missing.has(target.tube_id)) {
          missing.add(target.tube_id);
          add(`/initial_volumes_ml/${target.tube_id}`, "MISSING_INITIAL_VOLUME", "目标管缺少初始液量声明。", targetFields);
        }
        if (requested === null) target.invalid_volume = true;
        else target.planned_nl += requested;
      }
    }
    let source: SimulationSnapshot["sources"][number] | undefined;
    if ("source" in action) {
      source = gridSources.get(`${action.source.x},${action.source.y}`);
      if (source === undefined) add(`${path}/source`, "INVALID_REFERENCE", "来源格位没有活跃容器。", fields);
      depth(action.source.depth_z, `${path}/source/depth_z`, action_index);
    } else {
      source = sources.get(snapshot.bindings[action.action === "UV" ? "uv_pump" : "valve_water"]);
      if (source === undefined || !source.active) add(path, "INVALID_REFERENCE", "入口没有活跃来源。", fields);
    }
    const pump = action.action === "UV" ? "UV" : "SYRINGE", calibration = snapshot.calibrations[pump];
    let steps: bigint | null = null;
    if (requested !== null) {
      try { steps = quantizeVolumeNl(requested, calibration); }
      catch (error) {
        if (!(error instanceof NumericError) || error.code !== "ZERO_STEPS") throw error;
        steps = 0n;
        add(`${path}/volume_ml`, "ZERO_STEPS", "请求体积量化后不足 1 脉冲。", {
          action_index, minimum_request_nl: minimumRequestNl(calibration).toString(),
        });
      }
    }
    if (action.action === "滴加" && steps !== null && steps < BigInt(snapshot.actions.dropwise_portions)) {
      add(`${path}/volume_ml`, "INSUFFICIENT_STEPS", "总脉冲不足以按配置份数分配。", { action_index, maximum_portions: steps.toString() });
    }
    if (requested === null || steps === null || steps === 0n || source === undefined || !source.active) return;
    const common = { action_index, source_id: source.source_id, batch_id: source.batch_id,
      requested_nl: requested.toString(), total_steps: steps.toString(), nominal_volume_nl: nominalVolumeNl(steps, calibration),
      calibration_id: calibration.calibration_id, calibration_version: calibration.version };
    switch (action.action) {
      case "添加": case "滴加": case "滴定":
        if (source.kind === "grid" && target !== undefined) liquid_actions.push({ ...common, action: action.action,
          pump: "SYRINGE", batch_id: source.batch_id, target_tube: action.target_tube });
        break;
      case "加水":
        if (target !== undefined) liquid_actions.push({ ...common, action: "加水", pump: "SYRINGE", target_tube: action.target_tube });
        break;
      case "UV": liquid_actions.push({ ...common, action: "UV", pump: "UV", target_tube: null }); break;
    }
  }
  if (fixed_plan.move_list.length > limits.max_actions) add("/move_list", "OUT_OF_RANGE", "动作数量超过配置上限。");
  fixed_plan.move_list.forEach((action, action_index) => {
    const path = `/move_list/${action_index}`, fields = { action_index };
    if ("post_clean_count" in action && action.post_clean_count > limits.max_count) {
      add(`${path}/post_clean_count`, "OUT_OF_RANGE", "后置清洗次数超过配置上限。", fields);
    }
    switch (action.action) {
      case "启动":
        if (action_index !== 0) add(`${path}/action`, "INVALID_ACTION_ORDER", "启动只能位于首条。", fields);
        break;
      case "清洗": case "振荡":
        if (action.cycles > limits.max_count) add(`${path}/cycles`, "OUT_OF_RANGE", "次数超过配置上限。", fields);
        break;
      case "等待": {
        let duration: bigint;
        try { duration = secondsToMs(action.seconds); }
        catch (error) {
          if (!(error instanceof NumericError)) throw error;
          add(`${path}/seconds`, "INVALID_PRECISION", "等待时长必须能精确转换为整数毫秒。", fields);
          break;
        }
        if (duration > BigInt(limits.max_wait_ms)) add(`${path}/seconds`, "OUT_OF_RANGE", "等待时长超过配置上限。", fields);
        else wait_actions.push({ action_index, duration_ms: duration.toString() });
        break;
      }
      default: analyzeLiquid(action, action_index);
    }
  });
  for (const target of targets.values()) {
    if (target.initial_nl === null || target.invalid_volume) continue;
    const maximum = target.initial_nl + target.planned_nl;
    if (target.initial_nl <= target.capacity_nl && maximum > target.capacity_nl) {
      add("/move_list", "CAPACITY_EXCEEDED", "计划最大液量超过目标管容量。", { target_tube: target.tube_id });
    }
    target_totals.push({ tube_id: target.tube_id, capacity_nl: target.capacity_nl.toString(), initial_nl: target.initial_nl.toString(),
      planned_nl: target.planned_nl.toString(), maximum_nl: maximum.toString() });
  }
  return issues.length === 0 ? { valid: true, value: { fixed_plan, liquid_actions, wait_actions, target_totals } } : { valid: false, issues };
}
