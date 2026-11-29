import { TransferLocationKind, type TransferPositionRequest } from "../../../contracts/src/action-subprogress.js";
import { ActionType, ResiduePolicy } from "../../../contracts/src/plan.js";
import { CleanInlet } from "../../../contracts/src/plan-analysis.js";
import { PreflightPage, PreflightRole, PreflightState, type PositionPreview, type PreflightIssue, type SourceBudget } from "../../../contracts/src/plan-preflight.js";
import { CommunicationState, ReferenceKind } from "../../../contracts/src/device-results.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import type { SimulationInventory } from "../../../contracts/src/inventory.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { StandaloneCleanRoute, type CleanStrategyConfiguration, type SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import type { FixedPlan } from "../../../contracts/src/simulation-task.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import { adjustVolumeNl, nominalMlDisplay, nominalVolumeNl, type ExactRational } from "../domain/numeric.js";
import { analyzeSimulationPlan, missingCleanInlets } from "../domain/plan-analysis.js";
import { analyzeTaskAcceptanceResources } from "../domain/task-acceptance-resources.js";
import { lateralTravelZ, resolveTransferPosition, transferSourcePosition, TransferLocationError, TransferLocationErrorCode } from "../domain/transfer-location.js";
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
  if (resource === "start" || resource.startsWith("permit/") || resource.endsWith("/enable")) {
    const [,mode,boards] = resource.split("/");
    const detail = resource.startsWith("permit/") ? `Pico 当前为 ${mode}，本计划需要 ${boards} 的使能及运动许可。`
      : resource.endsWith("/enable") ? `${resource.split("/")[0]} 缺少本次连接的使能读回。` : "当前设备缺少运动许可。";
    return preflightIssue(ApiErrorCode.DeviceNotReady, resource, detail, PreflightPage.Calibration,
      "在校准页选择本计划需要的控制板，确认「准备实验运动许可」，再复检当前草稿。");
  }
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
function inventoryBalance(item: SimulationInventory | undefined, total: ExactRational) {
  if (!item) return { remaining_ml: null, reserved_ml: null, shortage_ml: null, reason: "来源或批次绑定已变化" };
  const reserved_ml = nominalMlDisplay(item.reserved);
  if (item.knowledge !== StateCertainty.Known || item.unresolved_effects.length)
    return { remaining_ml: null, reserved_ml, shortage_ml: null, reason: "可用库存待核对" };
  const available = adjustVolumeNl(item.remaining, item.reserved, -1) ?? zero;
  const shortage = adjustVolumeNl(total, available, -1) ?? zero;
  const shortage_ml = nominalMlDisplay(shortage);
  const reason = item.reserved.numerator !== "0" ? "存在库存预留"
    : shortage.numerator !== "0" ? `库存缺口 ${shortage_ml} mL` : null;
  return { remaining_ml: nominalMlDisplay(item.remaining), reserved_ml, shortage_ml, reason };
}
class PlanRequirements {
  readonly issues: PreflightIssue[] = [];
  readonly locations: PositionPreview["locations"] = [];
  private readonly amounts = new Map<string, { total: ExactRational; cleaning: ExactRational; calibrations: Map<string, number> }>();
  readonly unbound: readonly CleanInlet[];
  constructor(private readonly snapshot: SimulationSnapshot, plan: FixedPlan, private readonly geometry?: PlanGeometry,
    private readonly waterPreClean = waterPreCleanSteps(plan, snapshot, undefined)) {
    this.unbound = missingCleanInlets(plan, snapshot, waterPreClean.size > 0);
  }
  get sourceIds() { return [...this.amounts.keys()]; }
  volume(id: string, amount: ExactRational, calibration: { calibration_id: string; version: number }, cleaning = false) {
    const row = this.amounts.get(id) ?? { total: zero, cleaning: zero, calibrations: new Map<string, number>() };
    row.total = adjustVolumeNl(row.total, amount, 1)!;
    if (cleaning) row.cleaning = adjustVolumeNl(row.cleaning, amount, 1)!;
    row.calibrations.set(calibration.calibration_id, calibration.version);
    this.amounts.set(id, row);
  }
  private position(request: TransferPositionRequest, path: string) {
    const problems = this.geometry?.issues(request, path) ?? [];
    this.issues.push(...problems);
    try {
      const { x_steps, y_steps, z_steps } = resolveTransferPosition(this.snapshot, request);
      if (!problems.length) this.locations.push({ path, kind: request.kind, x_steps, y_steps, z_steps,
        post_lift_z_steps: lateralTravelZ(z_steps, this.snapshot.z_geometry?.lateral_max_steps ?? 0) });
    }
    catch (error) {
      if (error instanceof TransferLocationError && error.code === TransferLocationErrorCode.BottomReferenceChanged) {
        const reference = this.snapshot.z_geometry?.bottom_reference_steps, bottom = this.snapshot.resource_profiles.Z.max_position;
        this.issues.push(preflightIssue(ApiErrorCode.DeviceNotReady, path, `针尖高度测量时的 Z 下端为 ${reference ?? "未知"}，当前下端为 ${bottom} 脉冲。`,
          PreflightPage.Calibration, "在当前 Z 工作下端重新实测针尖高度，在校准页确认并保存后复检。"));
      } else this.issues.push(preflightIssue(ApiErrorCode.DeviceNotReady, path, "计划位置缺少有效坐标、液面或行程依据。", PreflightPage.Layout));
    }
  }
  private cleaning(strategy: CleanStrategyConfiguration, cycles: number, route: StandaloneCleanRoute | undefined, path: string) {
    if (!cycles) return;
    const { bindings, calibrations } = this.snapshot;
    this.position({ kind: TransferLocationKind.Waste, waste_id: strategy.waste_id }, path + "/waste");
    if (!this.unbound.includes(CleanInlet.SyringeClean))
      this.volume(bindings.syringe_clean, nominalVolumeNl(BigInt(cycles) * BigInt(strategy.aspirate.delta_steps), calibrations.SYRINGE), calibrations.SYRINGE, true);
    if (route !== StandaloneCleanRoute.SyringeOnly && !this.unbound.includes(CleanInlet.WaterPump))
      this.volume(bindings.water_pump, nominalVolumeNl(BigInt(cycles) * BigInt(strategy.water_dispense.delta_steps), calibrations.WATER), calibrations.WATER, true);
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
    if (action.action === ActionType.Add || this.waterPreClean.has(index))
      this.cleaning(actions.pre_clean, actions.pre_clean.cycles, actions.attached_clean_route, path + "/pre_clean");
    if (action.action === ActionType.Titrate && "residue_policy" in action && action.residue_policy === ResiduePolicy.DiscardToWaste && !action.post_clean_count)
      this.position({ kind: TransferLocationKind.Waste, waste_id: actions.post_clean.waste_id }, path + "/residue_policy/waste");
    if ("post_clean_count" in action) this.cleaning(actions.post_clean, action.post_clean_count, actions.attached_clean_route, path + "/post_clean");
  }
  private sourceLabel(source: SimulationSnapshot["sources"][number] | undefined, id: string, catalog: ReturnType<NonNullable<ServiceApplicationOptions["catalog"]>> | undefined) {
    const batch = catalog?.batches.rows.find(b => b.batch_id === source?.batch_id);
    const drug = catalog?.drugs.rows.find(d => d.drug_id === batch?.drug_id);
    if (source?.grid) return `${drug?.name ?? "试剂"} (${source.grid.x},${source.grid.y})`;
    const labels: Record<keyof SimulationSnapshot["bindings"], string> =
      { valve_water: "阀进水", syringe_clean: "注射泵清洗", water_pump: "水泵", uv_pump: "UV 泵" };
    const inlet = (Object.keys(labels) as (keyof typeof labels)[]).filter(key => this.snapshot.bindings[key] === id).map(key => labels[key]).join("、");
    return drug?.name || inlet || "固定来源";
  }
  inventory(options: ServiceApplicationOptions) {
    const budgets: SourceBudget[] = [];
    const catalog = options.catalog?.();
    for (const [id, { total, cleaning, calibrations }] of this.amounts) {
      const item = options.store.readInventory(id)?.value;
      const source = this.snapshot.sources.find(s => s.active && s.source_id === id);
      const label = this.sourceLabel(source, id, catalog);
      const { reason, ...balance } = inventoryBalance(source && source.batch_id === item?.batch_id ? item : undefined, total);
      budgets.push({ source_id: id, label, required_ml: nominalMlDisplay(total), cleaning_ml: nominalMlDisplay(cleaning), ...balance,
        calibrations: [...calibrations].map(([calibration_id, version]) => ({ calibration_id, version })) });
      if (reason) this.issues.push(preflightIssue(ApiErrorCode.DeviceNotReady, "inventory/" + id,
        `${label}：${reason}。本计划需要 ${nominalMlDisplay(total)} mL。`, PreflightPage.Sources));
    }
    return budgets;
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

function positionPreview(options: ServiceApplicationOptions, snapshot: SimulationSnapshot, locations: PositionPreview["locations"]): PositionPreview | undefined {
  if (!locations.length) return;
  const device = options.simulation_device_id ? options.store.readDevice(options.simulation_device_id)?.value : undefined;
  const z = device?.resources.Z;
  const current = device?.comm_state === CommunicationState.Synced && !device.unresolved_effects.length && z?.stopped.value === true
    && z.reference.value != null && z.reference.value !== ReferenceKind.None ? z.position.value : null;
  const limit = snapshot.z_geometry?.lateral_max_steps ?? 0;
  return { current_z_steps: current, lateral_max_steps: limit, lift_z_steps: current === null ? null : lateralTravelZ(current, limit), locations,
    layout_version: snapshot.layout.version, config_version: snapshot.config_version };
}
export function inspectPlanResources(options: ServiceApplicationOptions, plan: FixedPlan,
  { snapshot, resources }: ReturnType<ServiceApplicationOptions["resources"]>, field = Boolean(options.field_admission)) {
  const id = options.simulation_device_id;
  const device = id && snapshot.actions.water_pre_clean_in_action && plan.move_list.some(action => action.action === ActionType.Water)
    ? options.store.readDevice(id)?.value : undefined;
  const requirements = new PlanRequirements(snapshot, plan, field ? new PlanGeometry(snapshot) : undefined, waterPreCleanSteps(plan, snapshot, device));
  plan.move_list.forEach((action, index) => requirements.step(action, index));
  for (const inlet of requirements.unbound) {
    const binding = preflightIssue(ApiErrorCode.DeviceNotReady, "bindings/" + inlet, "清洗入口 " + inlet + " 尚未绑定有效来源。",
      PreflightPage.Layout, "打开布局的固定清洗水源设置，选择已登记的有效来源并保存。");
    requirements.issues.push(binding, { ...preflightIssue(ApiErrorCode.PreconditionFailed, "bindings/" + inlet + "/inventory",
      "绑定来源后才能核对该清洗入口的库存。", PreflightPage.Layout, binding.remedy), state: PreflightState.Pending, depends_on: [binding.id] });
  }
  const result = analyzeTaskAcceptanceResources(plan, snapshot, resources, createDefaultPlanLimits(), liquids => {
    for (const liquid of liquids) requirements.volume(liquid.source_id, liquid.nominal_volume_nl, {
      calibration_id: liquid.calibration_id, version: liquid.calibration_version });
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
  return { issues: requirements.issues, budgets: requirements.inventory(options), positions: positionPreview(options, snapshot, requirements.locations) };
}
import { waterPreCleanSteps } from "../domain/water-route.js";
