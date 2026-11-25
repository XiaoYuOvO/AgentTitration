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
const SaveSchema = Type.Object({ ...SavePlanSchema.properties,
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
  readonly description = "按拟用动作核对资源，只读。返回适用动作、本次规划布局的管位与容量、相关液源及现场库存。";
  constructor(connect: Connect) { super(PlanningResourcesSchema, connect); }
  override execute(input: Static<typeof PlanningResourcesSchema>) {
    return output(async () => new PlanningResources(await this.connect()).query(input));
  }
}
class PreviewTool extends ToolHandler<typeof PlanSchema> {
  readonly name = PlanningTool.Preview;
  readonly description = "只试算计划，按 ml 返回逐管预算和加水量。";
  constructor(connect: Connect) { super(PlanSchema, connect); }
  override execute(input: Static<typeof PlanSchema>) {
    return output(async () => planningBudget(businessData(await previewPlan(await this.connect(), input))));
  }
}
class SaveTool extends ToolHandler<typeof SaveSchema> {
  readonly name = PlanningTool.Save;
  readonly description = "正式预览并保存草稿，返回修订、步骤数、逐管预算及加水量。新建省略修订。";
  constructor(connect: Connect, private readonly plans: PlanApplication) { super(SaveSchema, connect); }
  override execute(input: Static<typeof SaveSchema>, signal: AbortSignal) {
    return output(async () => draftData(await this.plans.saveForPlanning({ ...input, expected_revision: input.expected_revision ?? 0 }, signal)));
  }
}
class QueryTool extends ToolHandler<typeof QueryPlansSchema> {
  readonly name = PlanningTool.Query;
  readonly description = "按名称读回完整草稿；不指定名称时分页列出草稿。";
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
