import type { ApiError } from "../../../contracts/src/runtime.js";
import type { LocalServiceClientCode } from "../../../shared-service/src/infrastructure/client/local-service-client.js";
import { DshClientCode } from "../service-client-error.js";
import { Type, type Static } from "@sinclair/typebox";
import { PlanSchema } from "../../../contracts/src/plan.js";
import type { DiscoveryFailureCode } from "../../../shared-service/src/infrastructure/client/discovery.js";
import { ClientFailureCode } from "../../../shared-service/src/infrastructure/client/http-client.js";
import { clientError, type Connect, type OperationResult } from "../service-client.js";
import { previewPlan, type PlanApplication } from "../plans/application.js";
import { QueryPlansSchema, SavePlanSchema } from "../plans/inputs.js";
import { PlanningResources, PlanningResourcesSchema } from "../plans/planning-resources.js";
import { businessData, planningFailure, planningBudget, PlanningError } from "../plans/planning-view.js";
import { ExperimentRuns, RunSchema, DraftPreflightSchema, AnalysisSchema, residueResumeIdentity } from "../plans/experiment-run.js";
import { Uuid } from "../../../contracts/src/common.js";
import { TaskAllowedOperation } from "../../../contracts/src/task-state.js";
import { ServiceResponseSchema, TaskResponseSchema } from "../../../contracts/src/service-http.js";
import { HttpMethod } from "../../../shared-service/src/infrastructure/client/http-client.js";
import { EvidenceSchema, readEvidence } from "./experiment-evidence.js";
import { McpToolName as Legacy, WaitControlSchema } from "./schemas.js";
import { Disclosure, ToolHandler, registerTools, text, type ToolTable } from "./tool-server.js";

enum PlanningTool {
  Resources = "get_planning_resources", Plan = "experiment_plan", Query = "query_experiment_plans", Discover = "get_experiment_capabilities",
}
enum RunTool { Preflight = "preflight_experiment_draft", Submit = "run_experiment_draft", Analyze = "analyze_experiment_run", Evidence = "read_experiment_evidence", Control = "control_experiment_run" }
enum PlanOperation { Preview = "preview", Save = "save" }
enum Area { Execution = "execution", Results = "results", Resources = "resources", Recovery = "recovery" }
const areas = {
  [Area.Execution]: [RunTool.Preflight, RunTool.Submit, RunTool.Analyze],
  [Area.Results]: [RunTool.Analyze, RunTool.Evidence],
  [Area.Resources]: [Legacy.QueryLabData, Legacy.QueryLabLayout, Legacy.EditLabData, Legacy.ImportLabData, Legacy.ExportLabData, Legacy.SaveVisionProject,
    Legacy.ViewCamera, Legacy.GetLabDiagnostics],
  [Area.Recovery]: [RunTool.Control, Legacy.ResumeExecution, Legacy.ReviseTitrationBudget,
    Legacy.GetDeviceReconciliation, Legacy.SubmitDeviceReconciliation, Legacy.GetLabDiagnostics, Legacy.GetRequestStatus],
} satisfies Record<Area, readonly string[]>;
const DiscoverSchema = Type.Object({ area: Type.Enum(Area), task_id: Type.Optional(Uuid), tool: Type.Optional(Type.String({ description: "从返回的候选名称中选择具体工具。" })) }, { additionalProperties: false });
const planFields = { ...PlanSchema.properties, initial_volumes_ml: { ...PlanSchema.properties.initial_volumes_ml,
  description: '每个 target_tube 的初始液量，单位 ml，键为实际管号。第一次提交就逐管填写。例：3 号空管和 5 号已有 0.2 ml 时填 {"3":0,"5":0.2}。仅无目标管时可省略。' } };
const EditSchema = Type.Object({ operation: Type.Enum(PlanOperation), ...planFields,
  name: Type.Optional(SavePlanSchema.properties.name), notes: Type.Optional(SavePlanSchema.properties.notes),
  expected_revision: Type.Optional(Type.Integer({ minimum: 0 })) }, { additionalProperties: false,
  if: { properties: { operation: { const: PlanOperation.Save } }, required: ["operation"] }, then: { properties: { name: {}, notes: {} }, required: ["name", "notes"] },
  else: { properties: { name: false, notes: false, expected_revision: false } } });

function draftData(result: OperationResult<{ value?: { data?: object; error?: Pick<ApiError, "code" | "details"> & { message?: string } };
  code?: ClientFailureCode; error?: { code: DshClientCode | DiscoveryFailureCode | LocalServiceClientCode } }>) {
  const value = result.value;
  if (result.ok && value.value?.data) return value.value.data;
  if (value.value?.error) throw planningFailure(value.value.error.code, value.value.error.details, value.value.error.message);
  throw new PlanningError(value.error?.code ?? value.code ?? ClientFailureCode.InvalidResponse);
}
async function output(run: () => Promise<object>) {
  try { return text(await run()); }
  catch (caught) {
    const error = caught instanceof PlanningError ? caught : new PlanningError(clientError(caught, null).error.code);
    return text({ ...error.receipt, error: { code: error.code, ...(error.message !== error.code && { message: error.message }),
      ...(error.issues?.length && { issues: error.issues }),
      ...(error.missing?.length && { missing: error.missing }), ...(error.conditions?.length && { conditions: error.conditions }) } }, true);
  }
}
class ResourceTool extends ToolHandler<typeof PlanningResourcesSchema> {
  readonly name = PlanningTool.Resources;
  readonly description = "按拟用动作核对资源，返回规划管位、容量、液源配置及账面库存。configured_on_site=true 表示现场目录已配置；实物是否就位须现场核实。余量未知时报告待盘点。";
  constructor(connect: Connect) { super(PlanningResourcesSchema, connect); }
  override execute(input: Static<typeof PlanningResourcesSchema>) {
    return output(async () => new PlanningResources(await this.connect()).query(input));
  }
}
class PlanTool extends ToolHandler<typeof EditSchema> {
  readonly name = PlanningTool.Plan;
  readonly description = "preview 试算；save 正式预览并保存草稿，须有名称、说明。仅写用户指定的步骤，start 表示独立启动动作。逐管填写初始量，空管填 0。回执仅表明本次未提交运行。";
  constructor(connect: Connect, private readonly plans: PlanApplication) { super(EditSchema, connect); }
  private readonly operations = {
    [PlanOperation.Preview]: async (input: Static<typeof EditSchema>) => planningBudget(businessData(await previewPlan(await this.connect(), input))),
    [PlanOperation.Save]: async (input: Static<typeof EditSchema>, signal: AbortSignal) => draftData(await this.plans.saveForPlanning({
      name: input.name!, notes: input.notes!, move_list: input.move_list, initial_volumes_ml: input.initial_volumes_ml ?? {},
      expected_revision: input.expected_revision ?? 0 }, signal)),
  };
  override execute(input: Static<typeof EditSchema>, signal: AbortSignal) { return output(() => this.operations[input.operation](input, signal)); }
}
const controlByOperation = {
  [TaskAllowedOperation.Pause]: RunTool.Control, [TaskAllowedOperation.Cancel]: RunTool.Control,
  [TaskAllowedOperation.Resume]: Legacy.ResumeExecution, [TaskAllowedOperation.ReviseBudget]: Legacy.ReviseTitrationBudget,
  [TaskAllowedOperation.Reconcile]: Legacy.SubmitDeviceReconciliation,
} satisfies Record<TaskAllowedOperation, string>;
const controlSchema = Type.Object({ ...WaitControlSchema.properties,
  operation: Type.Union([Type.Literal(TaskAllowedOperation.Pause), Type.Literal(TaskAllowedOperation.Cancel)]) }, { additionalProperties: false });
class ControlTool extends ToolHandler<typeof controlSchema> {
  readonly name = RunTool.Control;
  readonly description = "用户授权后暂停或取消任务，必须使用当前任务版本及服务实例。受理后核对实际状态。";
  constructor(connect: Connect, private readonly legacy: ToolTable) { super(controlSchema, connect); }
  override execute({ operation, ...input }: Static<typeof controlSchema>, signal: AbortSignal) {
    const names = { [TaskAllowedOperation.Pause]: Legacy.PauseExecution, [TaskAllowedOperation.Cancel]: Legacy.CancelExecution };
    return this.legacy[names[operation]]!.call(input, signal);
  }
}
class EvidenceTool extends ToolHandler<typeof EvidenceSchema> {
  readonly name = RunTool.Evidence;
  readonly description = "按任务分页读取事件、视觉终点结果或产物索引。空页和已清理分别报告。";
  constructor(connect: Connect) { super(EvidenceSchema, connect); }
  override execute(input: Static<typeof EvidenceSchema>) { return output(async () => readEvidence(await this.connect(), input)); }
}
class DiscoverTool extends ToolHandler<typeof DiscoverSchema> {
  readonly name = PlanningTool.Discover;
  readonly description = "按实验目的发现工具。execution 提供按修订执行和等待分析。资源维护及异常处置可按名称载入。";
  constructor(connect: Connect, private readonly visible: Disclosure, private readonly available: ToolTable) { super(DiscoverSchema, connect); }
  private async scope(area: Area, taskId?: string) {
    if (area === Area.Execution) {
      const connection = await this.connect();
      const service = businessData(await connection.client.request({ method: HttpMethod.Get, path: "/service",
        response_schema: ServiceResponseSchema, timeout_ms: 10000 }));
      return { candidates: areas[area].filter(name => name !== RunTool.Submit || service.capabilities.task_submit) as readonly string[], device_mode: service.device_mode, task_submit: service.capabilities.task_submit,
        supported_actions: service.capabilities.supported_actions };
    }
    if (area !== Area.Recovery) return { candidates: areas[area] as readonly string[] };
    const basic: string[] = [Legacy.GetLabDiagnostics, Legacy.GetDeviceReconciliation, Legacy.GetRequestStatus];
    if (!taskId) return { candidates: basic };
    const connection = await this.connect();
    const task = businessData(await connection.client.request({ method: HttpMethod.Get, path: "/tasks/" + taskId,
      response_schema: TaskResponseSchema, timeout_ms: 10000 }));
    if ("pruned" in task) return { candidates: basic, pruned: true };
    return { candidates: [...new Set([...basic, ...task.allowed_operations.map(op => controlByOperation[op])])],
      task: { task_id: task.task_id, status: task.status, expected_task_version: task.task_version, plan_revision: task.plan_revision,
        service_instance_id: connection.service_instance_id, allowed_operations: task.allowed_operations, pause: task.pause,
        ...residueResumeIdentity(task, connection.service_instance_id) } };
  }
  override execute({ area, tool, task_id }: Static<typeof DiscoverSchema>) {
    return output(async () => {
      const scope = await this.scope(area, task_id);
      if (tool && !scope.candidates.includes(tool)) throw new PlanningError(DshClientCode.OperationUnavailable);
      const names = tool ? [tool] : (area === Area.Execution || area === Area.Results ? scope.candidates : []);
      if (!await this.visible.reveal(names)) throw new PlanningError(DshClientCode.ToolsRefreshPending);
      return { ...scope, available: scope.candidates.filter(name => this.visible.has(name)),
        candidates: scope.candidates.map(name => ({ name, purpose: this.available[name]!.description, disclosed: this.visible.has(name),
          ...(!this.visible.has(name) && { discover: { area, tool: name, ...(task_id && { task_id }) } }) })) };
    });
  }
}
class PreflightTool extends ToolHandler<typeof DraftPreflightSchema> {
  readonly name = RunTool.Preflight;
  readonly description = "只读检查已保存草稿能否按指定模式运行，返回检查时刻、阻塞原因、处置人和入口。";
  constructor(connect: Connect, private readonly runs: ExperimentRuns) { super(DraftPreflightSchema, connect); }
  override execute(input: Static<typeof DraftPreflightSchema>) { return output(async () => this.runs.preflight(await this.connect(), input)); }
}
class SubmitTool extends ToolHandler<typeof RunSchema> {
  readonly name = RunTool.Submit;
  readonly description = "按草稿名、确切修订运行一次，返回任务编号。默认模拟。用户明确确认该修订实机运行后填写 mode=pico_field 和 confirm_field=true。重复调用沿用原任务，切换模式或独立重跑使用新运行序号。";
  constructor(connect: Connect, private readonly runs: ExperimentRuns) { super(RunSchema, connect); }
  override execute(input: Static<typeof RunSchema>, signal: AbortSignal) { return output(async () => this.runs.submit(await this.connect(), input, signal)); }
}
class AnalysisTool extends ToolHandler<typeof AnalysisSchema> {
  readonly name = RunTool.Analyze;
  readonly description = "按任务编号等候终态，返回执行模式、服务记录和计划预算。分别报告可核对的执行结果及实测限制。未结束时继续等待同一任务。";
  constructor(connect: Connect, private readonly runs: ExperimentRuns) { super(AnalysisSchema, connect); }
  override execute(input: Static<typeof AnalysisSchema>, signal: AbortSignal) { return output(async () => this.runs.analyze(await this.connect(), input, signal)); }
}
class QueryTool extends ToolHandler<typeof QueryPlansSchema> {
  readonly name = PlanningTool.Query;
  readonly description = "按名称读回完整草稿，省略名称则分页列出。读回后告知用户：打开「实验工作台」→「实验计划」，点击草稿名称复核。";
  constructor(connect: Connect, private readonly plans: PlanApplication) { super(QueryPlansSchema, connect); }
  override execute(input: Static<typeof QueryPlansSchema>) {
    return output(async () => draftData(await this.plans.query(input)));
  }
}
export function planningServer(connect: Connect, plans: PlanApplication, directory: string, legacy: ToolTable, all: boolean) {
  const runs = new ExperimentRuns(directory);
  const optional = Object.fromEntries(Object.values(areas).flat().filter(name => Object.hasOwn(legacy, name)).map(name => [name, legacy[name]!]));
  const available = { ...optional, [RunTool.Preflight]: new PreflightTool(connect, runs), [RunTool.Submit]: new SubmitTool(connect, runs), [RunTool.Analyze]: new AnalysisTool(connect, runs),
    [RunTool.Evidence]: new EvidenceTool(connect), [RunTool.Control]: new ControlTool(connect, legacy) };
  const initial = Object.values(PlanningTool);
  const visible = new Disclosure(all ? [...initial, ...Object.keys(available)] : initial);
  return registerTools({ [PlanningTool.Resources]: new ResourceTool(connect), [PlanningTool.Plan]: new PlanTool(connect, plans),
    [PlanningTool.Query]: new QueryTool(connect, plans), [PlanningTool.Discover]: new DiscoverTool(connect, visible, available), ...available }, visible);
}
