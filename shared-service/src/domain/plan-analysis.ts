import type { FixedPlan } from "../../../contracts/src/simulation-task.js";
import { CleanInlet } from "../../../contracts/src/plan-analysis.js";
import { StandaloneCleanRoute } from "../../../contracts/src/simulation-snapshot.js";
import type { DeepReadonly } from "../../../contracts/src/common.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { Plan, Source } from "../../../contracts/src/plan.js";
import { PlanIssueCode } from "../../../contracts/src/plan-analysis.js";
import type { PlanAnalysis, PlanAnalysisResult, PlanIssue } from "../../../contracts/src/plan-analysis.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import type { PlanLimits } from "../../../contracts/src/snapshot-validation.js";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import { AxisValidationCode, ZAxis } from "./axis.js";
import { liquidSurfaceSteps, TransferLocationError, TransferLocationErrorCode } from "./transfer-location.js";
import { waterSourceId } from "./water-route.js";
import { fillPlanDefaults } from "./fixed-plan.js";
import { NumericError, minimumRequestNl, nominalVolumeNl, quantizeVolumeNl, secondsToMs, volumeMlToNl } from "./numeric.js";
import { NumericErrorCode } from "./numeric-primitives.js";

type FixedAction = PlanAnalysis["fixed_plan"]["move_list"][number];
type FixedActionMap = { [A in ActionType]: Extract<FixedAction, { action: A }> };
type IssueFields = Pick<PlanIssue, "action_index" | "target_tube" | "minimum_request_nl" | "maximum_portions">;
type TargetState = {
  tube_id: number; capacity_nl: bigint; initial_nl: bigint | null;
  planned_nl: bigint; declared: boolean; invalid_volume: boolean;
};
type LiquidCommon = Omit<PlanAnalysis["liquid_actions"][number], "action" | "pump" | "target_tube">;
type GridLiquidCommon = LiquidCommon & Readonly<{ batch_id: string }>;
type GridSource = Extract<SimulationSnapshot["sources"][number], { kind: SourceContainerKind.Grid }>;

const depthIssueCodes = {
  [AxisValidationCode.InvalidPrecision]: PlanIssueCode.InvalidPrecision,
  [AxisValidationCode.ZeroSteps]: PlanIssueCode.ZeroSteps,
  [AxisValidationCode.OutOfRange]: PlanIssueCode.OutOfRange,
} as const satisfies Readonly<Record<AxisValidationCode, PlanIssueCode>>;
const depthIssueMessages = {
  [AxisValidationCode.InvalidPrecision]: "来源下针深度最多保留 6 位小数。",
  [AxisValidationCode.ZeroSteps]: "正下针深度量化后不足 1 脉冲。",
  [AxisValidationCode.OutOfRange]: "来源下针目标超出 Z 行程。",
} as const satisfies Readonly<Record<AxisValidationCode, string>>;

class PlanAnalysisContext {
  readonly issues: PlanIssue[] = [];
  readonly liquid_actions: PlanAnalysis["liquid_actions"][number][] = [];
  readonly wait_actions: PlanAnalysis["wait_actions"][number][] = [];
  readonly targets = new Map<string, TargetState>();
  readonly #sources: ReadonlyMap<string, SimulationSnapshot["sources"][number]>;
  readonly #gridSources = new Map<string, GridSource>();
  readonly #missing = new Set<number>();
  readonly #z: ZAxis;

  constructor(readonly snapshot: SimulationSnapshot, readonly limits: PlanLimits) {
    this.#z = new ZAxis(snapshot.resource_profiles[DeviceResource.Z]);
    this.#sources = new Map(snapshot.sources.map((source) => [source.source_id, source] as const));
    for (const source of snapshot.sources) {
      if (source.active && source.kind === SourceContainerKind.Grid) {
        this.#gridSources.set(`${source.grid.x},${source.grid.y}`, source);
      }
    }
    for (const target of snapshot.layout.targets) {
      this.targets.set(String(target.tube_id), { tube_id: target.tube_id, capacity_nl: volumeMlToNl(target.capacity_ml),
        initial_nl: null, planned_nl: 0n, declared: false, invalid_volume: false });
    }
  }

  addIssue(path: string, code: PlanIssueCode, message: string, fields: IssueFields = {}): void {
    this.issues.push({ path, code, message, ...fields });
  }

  volume(value: number, path: string, fields: IssueFields): bigint | null {
    try { return volumeMlToNl(value); }
    catch (error) {
      if (!(error instanceof NumericError)) throw error;
      this.addIssue(path, PlanIssueCode.InvalidPrecision, "体积必须能精确转换为整数纳升。", fields);
      return null;
    }
  }

  gridLiquid(volume_ml: number, target_tube: number, sourcePosition: DeepReadonly<Source>, action_index: number,
    dropwise = false): GridLiquidCommon | null {
    const { requested, target } = this.recordLiquidRequest(volume_ml, target_tube, action_index);
    const source = this.#gridSources.get(`${sourcePosition.x},${sourcePosition.y}`);
    if (source === undefined) {
      this.addIssue(`/move_list/${action_index}/source`, PlanIssueCode.InvalidReference,
        `来源格位 (${sourcePosition.x}, ${sourcePosition.y}) 没有活跃容器。请从当前布局选择来源的整数孔索引。`, { action_index });
    }
    if ("depth_z" in sourcePosition) this.depth(sourcePosition.depth_z, `/move_list/${action_index}/source/depth_z`, action_index);
    else if (source) {
      try { liquidSurfaceSteps(this.snapshot, source, sourcePosition.immersion_mm); }
      catch (cause) {
        if (!(cause instanceof TransferLocationError)) throw cause;
        const invalid = cause.code === TransferLocationErrorCode.InvalidPosition;
        const problem = invalid ? "按当前浸入量计算的下针位置超过 Z 行程。" : cause.code === TransferLocationErrorCode.BottomReferenceChanged
          ? "Z 下端基线已改变，请重新测量液面下针依据。" : "液面下针需要登记该来源的液面和 Z 高度标定。";
        this.addIssue(`/move_list/${action_index}/source/immersion_mm`, invalid ? PlanIssueCode.OutOfRange : PlanIssueCode.InvalidReference,
          `已找到来源孔 (${sourcePosition.x}, ${sourcePosition.y})。${problem} 若已核实绝对下针深度，可单独填写 depth_z（mm）。`, { action_index });
      }
    }
    const common = this.quantizeLiquid(requested, source, DeviceResource.Syringe, action_index, dropwise);
    return common !== null && source !== undefined && target !== undefined ? { ...common, batch_id: source.batch_id } : null;
  }

  waterLiquid(volume_ml: number, target_tube: number, action_index: number): LiquidCommon | null {
    return this.boundLiquid(volume_ml, target_tube, waterSourceId(this.snapshot), DeviceResource.Syringe, action_index);
  }

  uvLiquid(volume_ml: number, action_index: number): LiquidCommon | null {
    return this.boundLiquid(volume_ml, null, this.snapshot.bindings.uv_pump, DeviceResource.Uv, action_index);
  }

  private depth(value: number, path: string, action_index: number): void {
    const parsed = this.#z.parseCoordinate(value);
    const result = parsed.valid ? this.#z.validateDepth(parsed.value) : parsed;
    if (!result.valid) for (const issue of result.issues) {
      this.addIssue(path, depthIssueCodes[issue.code], depthIssueMessages[issue.code], { action_index });
    }
  }

  private recordLiquidRequest(value: number, target_tube: number | null, action_index: number): Readonly<{
    requested: bigint | null; target: TargetState | undefined;
  }> {
    const path = `/move_list/${action_index}`;
    const requested = this.volume(value, `${path}/volume_ml`, { action_index });
    let target: TargetState | undefined;
    if (target_tube !== null) {
      target = this.targets.get(String(target_tube));
      const fields = { action_index, target_tube };
      if (target === undefined) this.addIssue(`${path}/target_tube`, PlanIssueCode.InvalidReference, "目标管不存在。", fields);
      else {
        if (!target.declared && !this.#missing.has(target.tube_id)) {
          this.#missing.add(target.tube_id);
          this.addIssue(`/initial_volumes_ml/${target.tube_id}`, PlanIssueCode.MissingInitialVolume, "目标管缺少初始液量声明。", fields);
        }
        if (requested === null) target.invalid_volume = true;
        else target.planned_nl += requested;
      }
    }
    return { requested, target };
  }

  private boundLiquid(value: number, target_tube: number | null, source_id: string,
    pump: DeviceResource.Syringe | DeviceResource.Uv, action_index: number): LiquidCommon | null {
    const { requested, target } = this.recordLiquidRequest(value, target_tube, action_index);
    const source = this.#sources.get(source_id);
    if (source === undefined || !source.active) {
      this.addIssue(`/move_list/${action_index}`, PlanIssueCode.InvalidReference, "入口没有活跃来源。", { action_index });
    }
    const common = this.quantizeLiquid(requested, source, pump, action_index);
    return target_tube === null || target !== undefined ? common : null;
  }

  private quantizeLiquid(requested: bigint | null, source: SimulationSnapshot["sources"][number] | undefined,
    pump: DeviceResource.Syringe | DeviceResource.Uv, action_index: number, dropwise = false): LiquidCommon | null {
    const calibration = this.snapshot.calibrations[pump], path = `/move_list/${action_index}/volume_ml`;
    let steps: bigint | null = null;
    if (requested !== null) {
      try { steps = quantizeVolumeNl(requested, calibration); }
      catch (error) {
        if (!(error instanceof NumericError) || error.code !== NumericErrorCode.ZeroSteps) throw error;
        steps = 0n;
        this.addIssue(path, PlanIssueCode.ZeroSteps, "请求体积量化后不足 1 脉冲。", {
          action_index, minimum_request_nl: minimumRequestNl(calibration).toString(),
        });
      }
    }
    if (dropwise && steps !== null && steps < BigInt(this.snapshot.actions.dropwise_portions)) {
      this.addIssue(path, PlanIssueCode.InsufficientSteps, "总脉冲不足以按配置份数分配。", { action_index, maximum_portions: steps.toString() });
    }
    if (requested === null || steps === null || steps === 0n || source === undefined || !source.active) return null;
    return { action_index, source_id: source.source_id, batch_id: source.batch_id,
      requested_nl: requested.toString(), total_steps: steps.toString(), nominal_volume_nl: nominalVolumeNl(steps, calibration),
      calibration_id: calibration.calibration_id, calibration_version: calibration.version };
  }
}

abstract class PlanActionAnalyzer<A extends ActionType> {
  abstract analyze(action: FixedActionMap[A], action_index: number, context: PlanAnalysisContext): void;
}

class StartPlanAnalyzer extends PlanActionAnalyzer<ActionType.Start> {
  override analyze(_action: FixedActionMap[ActionType.Start], action_index: number, context: PlanAnalysisContext): void {
    if (action_index !== 0) {
      context.addIssue(`/move_list/${action_index}/action`, PlanIssueCode.InvalidActionOrder, "启动只能位于首条。", { action_index });
    }
  }
}

class AddPlanAnalyzer extends PlanActionAnalyzer<ActionType.Add> {
  override analyze(action: FixedActionMap[ActionType.Add], action_index: number, context: PlanAnalysisContext): void {
    const common = context.gridLiquid(action.volume_ml, action.target_tube, action.source, action_index);
    if (common !== null) context.liquid_actions.push({ ...common, action: ActionType.Add,
      pump: DeviceResource.Syringe, target_tube: action.target_tube });
  }
}

class DropwisePlanAnalyzer extends PlanActionAnalyzer<ActionType.Dropwise> {
  override analyze(action: FixedActionMap[ActionType.Dropwise], action_index: number, context: PlanAnalysisContext): void {
    const common = context.gridLiquid(action.volume_ml, action.target_tube, action.source, action_index, true);
    if (common !== null) context.liquid_actions.push({ ...common, action: ActionType.Dropwise,
      pump: DeviceResource.Syringe, target_tube: action.target_tube });
  }
}

class TitratePlanAnalyzer extends PlanActionAnalyzer<ActionType.Titrate> {
  override analyze(action: FixedActionMap[ActionType.Titrate], action_index: number, context: PlanAnalysisContext): void {
    const common = context.gridLiquid(action.volume_ml, action.target_tube, action.source, action_index);
    if (common !== null) context.liquid_actions.push({ ...common, action: ActionType.Titrate,
      pump: DeviceResource.Syringe, target_tube: action.target_tube });
  }
}

class CleanPlanAnalyzer extends PlanActionAnalyzer<ActionType.Clean> {
  override analyze(action: FixedActionMap[ActionType.Clean], action_index: number, context: PlanAnalysisContext): void {
    validateCycles(action.cycles, action_index, context);
  }
}

class WaterPlanAnalyzer extends PlanActionAnalyzer<ActionType.Water> {
  override analyze(action: FixedActionMap[ActionType.Water], action_index: number, context: PlanAnalysisContext): void {
    const common = context.waterLiquid(action.volume_ml, action.target_tube, action_index);
    if (common !== null) context.liquid_actions.push({ ...common, action: ActionType.Water,
      pump: DeviceResource.Syringe, target_tube: action.target_tube });
  }
}

class UvPlanAnalyzer extends PlanActionAnalyzer<ActionType.Uv> {
  override analyze(action: FixedActionMap[ActionType.Uv], action_index: number, context: PlanAnalysisContext): void {
    const common = context.uvLiquid(action.volume_ml, action_index);
    if (common !== null) context.liquid_actions.push({ ...common, action: ActionType.Uv, pump: DeviceResource.Uv, target_tube: null });
  }
}

class ShakePlanAnalyzer extends PlanActionAnalyzer<ActionType.Shake> {
  override analyze(action: FixedActionMap[ActionType.Shake], action_index: number, context: PlanAnalysisContext): void {
    validateCycles(action.cycles, action_index, context);
  }
}

class WaitPlanAnalyzer extends PlanActionAnalyzer<ActionType.Wait> {
  override analyze(action: FixedActionMap[ActionType.Wait], action_index: number, context: PlanAnalysisContext): void {
    const path = `/move_list/${action_index}/seconds`, fields = { action_index };
    let duration: bigint;
    try { duration = secondsToMs(action.seconds); }
    catch (error) {
      if (!(error instanceof NumericError)) throw error;
      context.addIssue(path, PlanIssueCode.InvalidPrecision, "等待时长必须能精确转换为整数毫秒。", fields);
      return;
    }
    if (duration > BigInt(context.limits.max_wait_ms)) context.addIssue(path, PlanIssueCode.OutOfRange, "等待时长超过配置上限。", fields);
    else context.wait_actions.push({ action_index, duration_ms: duration.toString() });
  }
}

function validateCycles(cycles: number, action_index: number, context: PlanAnalysisContext): void {
  if (cycles > context.limits.max_count) {
    context.addIssue(`/move_list/${action_index}/cycles`, PlanIssueCode.OutOfRange, "次数超过配置上限。", { action_index });
  }
}

const analyzers: { readonly [A in ActionType]: PlanActionAnalyzer<A> } = Object.freeze({
  [ActionType.Start]: new StartPlanAnalyzer(),
  [ActionType.Add]: new AddPlanAnalyzer(),
  [ActionType.Dropwise]: new DropwisePlanAnalyzer(),
  [ActionType.Titrate]: new TitratePlanAnalyzer(),
  [ActionType.Clean]: new CleanPlanAnalyzer(),
  [ActionType.Water]: new WaterPlanAnalyzer(),
  [ActionType.Uv]: new UvPlanAnalyzer(),
  [ActionType.Shake]: new ShakePlanAnalyzer(),
  [ActionType.Wait]: new WaitPlanAnalyzer(),
});

function analyzeAction<A extends ActionType>(kind: A, action: FixedActionMap[A], action_index: number, context: PlanAnalysisContext): void {
  analyzers[kind].analyze(action, action_index, context);
}

export function missingCleanInlets(plan: FixedPlan, snapshot: SimulationSnapshot, waterPreClean = false): CleanInlet[] {
  const standalone = plan.move_list.some(a => a.action === ActionType.Clean);
  const attached = waterPreClean || plan.move_list.some(a => a.action === ActionType.Add || ("post_clean_count" in a && a.post_clean_count > 0));
  if (!standalone && !attached) return [];
  const inlets = [CleanInlet.SyringeClean];
  if ((standalone && snapshot.actions.standalone_clean_route !== StandaloneCleanRoute.SyringeOnly)
    || (attached && snapshot.actions.attached_clean_route !== StandaloneCleanRoute.SyringeOnly)) inlets.push(CleanInlet.WaterPump);
  return inlets.filter(inlet => !snapshot.sources.some(s => s.active && s.kind === SourceContainerKind.Fixed && s.source_id === snapshot.bindings[inlet]));
}

export function analyzeSimulationPlan(
  plan: DeepReadonly<Plan>, snapshot: SimulationSnapshot, limits: PlanLimits,
  collectLiquids?: (actions: PlanAnalysis["liquid_actions"]) => void,
): PlanAnalysisResult {
  const fixed_plan = fillPlanDefaults(plan), context = new PlanAnalysisContext(snapshot, limits);
  const target_totals: PlanAnalysis["target_totals"][number][] = [];
  for (const [key, value] of Object.entries(fixed_plan.initial_volumes_ml)) {
    const path = `/initial_volumes_ml/${key}`, target = context.targets.get(key);
    const fields: IssueFields = target === undefined ? {} : { target_tube: target.tube_id };
    const initial = context.volume(value, path, fields);
    if (target === undefined) context.addIssue(path, PlanIssueCode.InvalidReference, "液量声明的目标管不存在。", fields);
    else {
      target.declared = true;
      target.initial_nl = initial;
      if (initial !== null && initial > target.capacity_nl) context.addIssue(path, PlanIssueCode.CapacityExceeded, "初始液量超过目标管容量。", fields);
    }
  }
  if (fixed_plan.move_list.length > limits.max_actions) context.addIssue("/move_list", PlanIssueCode.OutOfRange, "动作数量超过配置上限。");
  fixed_plan.move_list.forEach((action, action_index) => {
    if ("post_clean_count" in action && action.post_clean_count > limits.max_count) {
      context.addIssue(`/move_list/${action_index}/post_clean_count`, PlanIssueCode.OutOfRange, "后置清洗次数超过配置上限。", { action_index });
    }
    analyzeAction(action.action, action, action_index, context);
  });
  for (const target of context.targets.values()) {
    if (target.initial_nl === null || target.invalid_volume) continue;
    const maximum = target.initial_nl + target.planned_nl;
    if (target.initial_nl <= target.capacity_nl && maximum > target.capacity_nl) {
      context.addIssue("/move_list", PlanIssueCode.CapacityExceeded, "计划最大液量超过目标管容量。", { target_tube: target.tube_id });
    }
    target_totals.push({ tube_id: target.tube_id, capacity_nl: target.capacity_nl.toString(), initial_nl: target.initial_nl.toString(),
      planned_nl: target.planned_nl.toString(), maximum_nl: maximum.toString() });
  }
  collectLiquids?.(context.liquid_actions);
  const missing = missingCleanInlets(fixed_plan, snapshot);
  return context.issues.length === 0
    ? { valid: true, value: { fixed_plan, ...(missing.length && { missing_clean_inlets: missing }), liquid_actions: context.liquid_actions, wait_actions: context.wait_actions, target_totals } }
    : { valid: false, issues: context.issues };
}
