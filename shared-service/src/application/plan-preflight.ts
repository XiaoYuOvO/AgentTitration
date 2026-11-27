import { TransferLocationKind, type TransferPositionRequest } from "../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { CleanInlet } from "../../../contracts/src/plan-analysis.js";
import { PreflightPage, PreflightRole, PreflightState, type PreflightIssue } from "../../../contracts/src/plan-preflight.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { StandaloneCleanRoute, type CleanStrategyConfiguration, type SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import type { FixedPlan } from "../../../contracts/src/simulation-task.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import { adjustVolumeNl, nominalVolumeNl, type ExactRational } from "../domain/numeric.js";
import { analyzeSimulationPlan, missingCleanInlets } from "../domain/plan-analysis.js";
import { analyzeTaskAcceptanceResources } from "../domain/task-acceptance-resources.js";
import { resolveTransferPosition, transferSourcePosition } from "../domain/transfer-location.js";
import { HoleFixture, type FixtureHole, type GeometryIssue } from "../../../contracts/src/layout-fixtures.js";
import { holeLabel, inspectFixture } from "../domain/fixture-geometry.js";
import type { ServiceApplicationOptions } from "./service-application.js";

const remedies: Readonly<Record<PreflightPage, string>> = {
  [PreflightPage.Plans]: "打开该修订，调整所列步骤并保存，随后复检。",
  [PreflightPage.Sources]: "查看对应来源与固定水路绑定，核对批次并登记足够的可用余量。",
  [PreflightPage.Layout]: "在工作台核对相应孔位、液面和有效行程，预览并发布布局。",
  [PreflightPage.Calibration]: "在校准页读取板端状态，核对所列资源并完成相应准备。",
  [PreflightPage.Cameras]: "在摄像头设置中核对所选设备可用后复检。",
  [PreflightPage.Issues]: "核对原请求或运行目录的问题，完成处置后返回计划复检。",
};
export function preflightIssue(code: ApiErrorCode, resource: string, message: string, page: PreflightPage, remedy = remedies[page],
  role = PreflightRole.Operator): PreflightIssue {
  return { id: code + ":" + resource, code, resource, message, remedy, page, role, state: PreflightState.Blocked, depends_on: [] };
}
export function fieldIssue(resource: string): PreflightIssue {
  if (resource.startsWith("inventory/")) return preflightIssue(ApiErrorCode.DeviceNotReady, resource, "该来源的绑定、库存或预留与计划不符。", PreflightPage.Sources);
  const actions: Record<string, string> = {
    "SYRINGE/empty_limit": "在注射泵校准页核对当前上下端参考，在现场查明下限可以排空后提交确认。",
    "SYRINGE/empty": "在注射泵校准页复核排液位、下限和停稳读数，再完成设备准备。",
    "SYRINGE/calibration": "在设备校准页登记并发布本机注射泵标定。",
    "VALVE/outlet": "从校准页选择排液阀位，读取阀位并复检。",
    liquid_path: "在校准页检查液路和未决请求，按界面列出的步骤完成交接。",
    stop: "查看校准问题处置和原请求，按受影响资源核对并复读两板停机状态。",
    device: "在校准页检查连接状态，重连设备后刷新读数。",
  };
  if (resource === "start") return preflightIssue(ApiErrorCode.DeviceNotReady, resource, "当前设备尚未准备启动。", PreflightPage.Plans,
    "打开计划，将 start 设为首条动作并保存修订。");
  return preflightIssue(ApiErrorCode.DeviceNotReady, resource, "当前设备缺少执行依据：" + resource, PreflightPage.Calibration, actions[resource]);
}

export function fieldIssues(resources: readonly string[]) {
  const issues = resources.map(fieldIssue), limit = issues.find(i => i.resource === "SYRINGE/empty_limit");
  return issues.map(issue => limit && issue.resource === "SYRINGE/empty"
    ? { ...issue, state: PreflightState.Pending, depends_on: [limit.id] } : issue);
}
const zero = { numerator: "0", denominator: "1" };

type LocationOf<K extends TransferLocationKind> = Extract<TransferPositionRequest, { kind: K }>;
interface FixtureBinding { fixture: HoleFixture; hole: FixtureHole }
abstract class PositionFixture<K extends TransferLocationKind> {
  abstract find(request: LocationOf<K>, snapshot: SimulationSnapshot): FixtureBinding | undefined;
}
const platformBinding = (r: { x: number; y: number } | null | undefined): FixtureBinding | undefined => r
  ? { fixture: HoleFixture.Platform, hole: { fixture: HoleFixture.Platform, row: r.x, column: r.y } } : undefined;
class SourceFixture extends PositionFixture<TransferLocationKind.Source> {
  override find(request: LocationOf<TransferLocationKind.Source>, snapshot: SimulationSnapshot) {
    return platformBinding(snapshot.sources.find(s => s.source_id === request.source_id)?.grid);
  }
}
class WasteFixture extends PositionFixture<TransferLocationKind.Waste> {
  override find(request: LocationOf<TransferLocationKind.Waste>, snapshot: SimulationSnapshot) {
    const a = snapshot.actions;
    if (![a.pre_clean, a.post_clean, a.standalone_clean].some(c => c.waste_id.toLowerCase() === request.waste_id.toLowerCase())) return;
    return platformBinding(snapshot.layout.fixture_use?.waste);
  }
}
class TargetFixture extends PositionFixture<TransferLocationKind.Target> {
  override find(request: LocationOf<TransferLocationKind.Target>, snapshot: SimulationSnapshot): FixtureBinding | undefined {
    if (snapshot.layout.rack_grid) return { fixture: HoleFixture.Rack, hole: { fixture: HoleFixture.Rack, column: request.tube_id } };
  }
}
const positionFixtures: { [K in TransferLocationKind]: PositionFixture<K> } = {
  [TransferLocationKind.Source]: new SourceFixture(), [TransferLocationKind.Waste]: new WasteFixture(), [TransferLocationKind.Target]: new TargetFixture(),
};
class PlanGeometry {
  private readonly checks = new Map<HoleFixture, GeometryIssue[]>();
  constructor(private readonly snapshot: SimulationSnapshot) {}
  issues<K extends TransferLocationKind>(request: LocationOf<K>, path: string) {
    const location = positionFixtures[request.kind as K].find(request, this.snapshot);
    if (!location) return [];
    const { fixture, hole } = location, layout = this.snapshot.layout;
    const issues = this.checks.get(fixture) ?? inspectFixture(layout, this.snapshot, fixture).issues;
    this.checks.set(fixture, issues);
    return issues.map((issue, i) => ({ ...preflightIssue(ApiErrorCode.DeviceNotReady, path,
      `布局 v${layout.version}，步骤用孔 ${holeLabel(hole)}。 ${issue.message}`, PreflightPage.Layout, issue.remedy),
      id: `geometry:${path}:${issue.reason}:${i}`, geometry: { ...issue, work_hole: hole, layout_version: layout.version } }));
  }
}
class PlanRequirements {
  readonly issues: PreflightIssue[] = [];
  private readonly amounts = new Map<string, ExactRational>();
  readonly unbound: readonly CleanInlet[];
  constructor(private readonly snapshot: SimulationSnapshot, plan: FixedPlan, private readonly geometry?: PlanGeometry) {
    this.unbound = missingCleanInlets(plan, snapshot);
  }
  get sourceIds() { return [...this.amounts.keys()]; }
  volume(id: string, amount: ExactRational) { this.amounts.set(id, adjustVolumeNl(this.amounts.get(id) ?? zero, amount, 1)!); }
  private position(request: TransferPositionRequest, path: string) {
    if (this.geometry) this.issues.push(...this.geometry.issues(request, path));
    try { resolveTransferPosition(this.snapshot, request); }
    catch { this.issues.push(preflightIssue(ApiErrorCode.DeviceNotReady, path, "计划位置缺少有效坐标、液面或行程依据。", PreflightPage.Layout)); }
  }
  private cleaning(strategy: CleanStrategyConfiguration, cycles: number, route: StandaloneCleanRoute | undefined, path: string) {
    if (!cycles) return;
    const { bindings, calibrations } = this.snapshot;
    this.position({ kind: TransferLocationKind.Waste, waste_id: strategy.waste_id }, path + "/waste");
    if (!this.unbound.includes(CleanInlet.SyringeClean))
      this.volume(bindings.syringe_clean, nominalVolumeNl(BigInt(cycles) * BigInt(strategy.aspirate.delta_steps), calibrations.SYRINGE));
    if (route !== StandaloneCleanRoute.SyringeOnly && !this.unbound.includes(CleanInlet.WaterPump))
      this.volume(bindings.water_pump, nominalVolumeNl(BigInt(cycles) * BigInt(strategy.water_dispense.delta_steps), calibrations.WATER));
  }
  step(action: FixedPlan["move_list"][number], index: number) {
    const { actions, sources } = this.snapshot, path = "/move_list/" + index;
    if ("target_tube" in action && this.snapshot.layout.targets.some(t => t.tube_id === action.target_tube))
      this.position({ kind: TransferLocationKind.Target, tube_id: action.target_tube }, path + "/target_tube");
    if ("source" in action) {
      const source = sources.find(s => s.active && s.grid?.x === action.source.x && s.grid.y === action.source.y);
      if (source) this.position(transferSourcePosition(source.source_id, action.source), path + "/source");
    }
    if (action.action === ActionType.Clean) this.cleaning(actions.standalone_clean, action.cycles, actions.standalone_clean_route, path);
    if (action.action === ActionType.Add) this.cleaning(actions.pre_clean, actions.pre_clean.cycles, actions.attached_clean_route, path + "/pre_clean");
    if ("post_clean_count" in action) this.cleaning(actions.post_clean, action.post_clean_count, actions.attached_clean_route, path + "/post_clean");
  }
  inventory(options: ServiceApplicationOptions) {
    for (const [id, amount] of this.amounts) {
      const item = options.store.readInventory(id)?.value;
      const source = this.snapshot.sources.find(s => s.active && s.source_id === id);
      if (!source || !item || item.batch_id !== source.batch_id || item.knowledge !== StateCertainty.Known || item.unresolved_effects.length
        || item.reserved.numerator !== "0" || !adjustVolumeNl(item.remaining, amount, -1)) {
        const inlet = Object.entries(this.snapshot.bindings).filter(([, value]) => value === id).map(([name]) => name).join("、");
        this.issues.push(preflightIssue(ApiErrorCode.DeviceNotReady, "inventory/" + id,
          (inlet || "试剂来源") + " 缺少可用库存或来源绑定。", PreflightPage.Sources));
      }
    }
  }
}
export function occupiedSources(plan: FixedPlan, snapshot: SimulationSnapshot): ReadonlySet<string> {
  const requirements = new PlanRequirements(snapshot, plan);
  plan.move_list.forEach((action, index) => requirements.step(action, index));
  const analysis = analyzeSimulationPlan(plan, snapshot, createDefaultPlanLimits());
  const ids = analysis.valid ? analysis.value.liquid_actions.map(item => item.source_id) : snapshot.sources.map(item => item.source_id);
  return new Set([...ids, ...requirements.sourceIds].map(id => id.toLowerCase()));
}

export function resumeGeometryIssue({ value }: SimulationTaskEntity) {
  if (value.mock) return null;
  const requirements = new PlanRequirements(value.snapshot, value.plan, new PlanGeometry(value.snapshot));
  value.plan.move_list.slice(value.action_index).forEach((action, i) => requirements.step(action, i + value.action_index));
  const issues = requirements.issues.filter(issue => issue.geometry);
  return issues.length ? { code: ApiErrorCode.PreconditionFailed, message: issues[0]!.message + " 请处置原任务，用修正布局重新受理。",
    details: { issues } } : null;
}

export function planResourceIssues(options: ServiceApplicationOptions, plan: FixedPlan,
  { snapshot, resources }: ReturnType<ServiceApplicationOptions["resources"]>, field = Boolean(options.field_admission)): PreflightIssue[] {
  const requirements = new PlanRequirements(snapshot, plan, field ? new PlanGeometry(snapshot) : undefined);
  plan.move_list.forEach((action, index) => requirements.step(action, index));
  for (const inlet of requirements.unbound) {
    const binding = preflightIssue(ApiErrorCode.DeviceNotReady, "bindings/" + inlet, "清洗入口 " + inlet + " 尚未绑定有效来源。",
      PreflightPage.Layout, "打开布局的固定清洗水源设置，选择已登记的有效来源并保存。");
    requirements.issues.push(binding, { ...preflightIssue(ApiErrorCode.PreconditionFailed, "bindings/" + inlet + "/inventory",
      "绑定来源后才能核对该清洗入口的库存。", PreflightPage.Layout, binding.remedy), state: PreflightState.Pending, depends_on: [binding.id] });
  }
  const result = analyzeTaskAcceptanceResources(plan, snapshot, resources, createDefaultPlanLimits(), liquids => {
    for (const liquid of liquids) requirements.volume(liquid.source_id, liquid.nominal_volume_nl);
  });
  if (!result.valid) {
    const positions = new Map(requirements.issues.filter(i => i.resource.startsWith("/move_list/")).map(i => [i.resource, i]));
    const dependencies = new Set<string>();
    for (const item of result.issues) {
      const position = positions.get(item.path);
      if (position) { dependencies.add(position.id); continue; }
      const issue = { ...preflightIssue(ApiErrorCode.InvalidPlan, item.path, item.message, PreflightPage.Plans), id: item.code + ":" + item.path };
      requirements.issues.push(issue); dependencies.add(issue.id);
    }
    requirements.issues.push({ ...preflightIssue(ApiErrorCode.PreconditionFailed, "plan/budget", "补齐所列依据后复检整份计划。", PreflightPage.Plans),
      state: PreflightState.Pending, depends_on: [...dependencies] });
  }
  requirements.inventory(options);
  return requirements.issues;
}
