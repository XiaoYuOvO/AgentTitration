import { Type, type Static, type TSchema, type TObject } from "@sinclair/typebox";
import { PlanSchema } from "../../../contracts/src/plan.js";
import type { JsonValue } from "../../../contracts/src/runtime.js";
import { ClientFailureCode } from "../../../shared-service/src/infrastructure/client/http-client.js";
import { clientError, type Connect, type OperationResult } from "../service-client.js";
import { previewPlan, type PlanApplication } from "../plans/application.js";
import { QueryPlansSchema, SavePlanSchema } from "../plans/inputs.js";
import { PlanningResources, PlanningResourcesSchema } from "../plans/planning-resources.js";
import { businessData, planIssues, planningBudget, PlanningError } from "../plans/planning-view.js";
import { ToolHandler, registerTools, text } from "./tool-server.js";

enum PlanningTool {
  Resources = "get_planning_resources", Preview = "preview_experiment_plan",
  Save = "save_experiment_plan", Query = "query_experiment_plans",
}
const planFields = { ...PlanSchema.properties, initial_volumes_ml: { ...PlanSchema.properties.initial_volumes_ml,
  description: '每个 target_tube 的初始液量，单位 ml，键为实际管号。第一次提交就逐管填写。例：3 号空管和 5 号已有 0.2 ml 时填 {"3":0,"5":0.2}。仅无目标管时可省略。' } };
const PreviewSchema = Type.Object(planFields, { additionalProperties: false });
const SaveSchema = Type.Object({ ...SavePlanSchema.properties, ...planFields,
  expected_revision: Type.Optional(Type.Integer({ minimum: 0, description: "新建可省略。修改填写读回的修订号。" })) }, { additionalProperties: false });

function draftData(result: OperationResult<{ value?: { data?: object; error?: { code: string; details: JsonValue } };
  code?: string; error?: { code: string } }>) {
  const value = result.value;
  if (result.ok && value.value?.data) return value.value.data;
  if (value.value?.error) throw new PlanningError(value.value.error.code, planIssues(value.value.error.details));
  throw new PlanningError(value.error?.code ?? value.code ?? ClientFailureCode.InvalidResponse);
}
async function output(run: () => Promise<object>) {
  try { return text(await run()); }
  catch (caught) {
    const error = caught instanceof PlanningError ? caught : new PlanningError(clientError(caught, null).error.code);
    return text({ error: { code: error.code, ...(error.issues?.length && { issues: error.issues }) } }, true);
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
class PreviewTool extends ToolHandler<typeof PreviewSchema> {
  readonly name = PlanningTool.Preview;
  readonly description = "只试算计划，按 ml 返回逐管预算和加水量。";
  constructor(connect: Connect) { super(PreviewSchema, connect); }
  override execute(input: Static<typeof PlanSchema>) {
    return output(async () => planningBudget(businessData(await previewPlan(await this.connect(), input))));
  }
}
class SaveTool extends ToolHandler<typeof SaveSchema> {
  readonly name = PlanningTool.Save;
  readonly description = "正式预览并保存草稿。首次调用按管号填 initial_volumes_ml，用户指定空管时逐管填 0。返回修订和预算；execution_submitted=false 表示本次未提交运行，设备开停状态须另行观测。";
  constructor(connect: Connect, private readonly plans: PlanApplication) { super(SaveSchema, connect); }
  override execute(input: Static<typeof SaveSchema>, signal: AbortSignal) {
    return output(async () => draftData(await this.plans.saveForPlanning({ ...input, expected_revision: input.expected_revision ?? 0 }, signal)));
  }
}
class QueryTool extends ToolHandler<typeof QueryPlansSchema> {
  readonly name = PlanningTool.Query;
  readonly description = "按名称读回完整草稿，省略名称则分页列出。读回后告知用户：打开「实验工作台」→「实验计划」，点击草稿名称复核。";
  constructor(connect: Connect, private readonly plans: PlanApplication) { super(QueryPlansSchema, connect); }
  override execute(input: Static<typeof QueryPlansSchema>) {
    return output(async () => draftData(await this.plans.query(input)));
  }
}
export function planningServer(connect: Connect, plans: PlanApplication) {
  return registerTools({
    [PlanningTool.Resources]: new ResourceTool(connect), [PlanningTool.Preview]: new PreviewTool(connect),
    [PlanningTool.Save]: new SaveTool(connect, plans), [PlanningTool.Query]: new QueryTool(connect, plans),
  } satisfies Record<PlanningTool, ToolHandler<TSchema & Pick<TObject, "type">>>);
}
