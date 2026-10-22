import { PlanSchema } from "../../../../contracts/src/plan.js";
import { TaskAcceptanceContextSchema } from "../../../../contracts/src/plan-analysis.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { createDefaultPlanLimits } from "../../../../contracts/src/snapshot-validation.js";
import type { PlanLimits } from "../../../../contracts/src/snapshot-validation.js";
import { TaskAcceptedDraftSchema } from "../../../../contracts/src/task-commit.js";
import { createEmptyTaskAcceptanceResources } from "../../../../contracts/src/task-acceptance-resources.js";
import type { TaskBusinessCommit } from "../../../../contracts/src/task-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { SchemaIssue } from "../../../../contracts/src/validation.js";
import { analyzeSimulationPlan } from "../../domain/plan-analysis.js";

const validatePlan = createValidator(PlanSchema);
const validateContext = createValidator(TaskAcceptanceContextSchema);
const validateDraft = createValidator(TaskAcceptedDraftSchema);
export type TaskAcceptanceErrorCode = "INVALID_PLAN" | "INVALID_CONTEXT" | "INVALID_SNAPSHOT" | "INVALID_IDENTITY" | "UNSUPPORTED_ACTION";
export class TaskAcceptanceError extends Error {
  constructor(readonly code: TaskAcceptanceErrorCode, readonly issues: readonly SchemaIssue[]) {
    super({ INVALID_PLAN: "计划未通过校验。", INVALID_CONTEXT: "受理上下文无效。", INVALID_SNAPSHOT: "模拟快照无效。",
      INVALID_IDENTITY: "受理身份关联不一致。", UNSUPPORTED_ACTION: "当前受理入口仅支持等待动作。" }[code]);
    this.name = "TaskAcceptanceError";
  }
}
export type TaskAcceptanceInput = Readonly<{
  submitted_plan: unknown; snapshot: SimulationSnapshot; context: unknown; limits?: PlanLimits;
}>;

export function buildTaskAcceptance(input: TaskAcceptanceInput): Extract<TaskBusinessCommit, { event_type: "task_accepted" }> {
  const plan = validatePlan(input.submitted_plan);
  if (!plan.valid) throw new TaskAcceptanceError("INVALID_PLAN", plan.issues);
  const checked = validateContext(input.context);
  if (!checked.valid) throw new TaskAcceptanceError("INVALID_CONTEXT", checked.issues.map((issue) => ({ ...issue, path: `/context${issue.path}` })));
  const context = checked.value;
  if (context.task_id !== context.correlation.task_id || context.action_ids.length !== plan.value.move_list.length) {
    throw new TaskAcceptanceError("INVALID_IDENTITY", [{
      path: context.task_id !== context.correlation.task_id ? "/context/correlation/task_id" : "/context/action_ids",
      code: "INVALID_IDENTITY", message: "任务关联或动作身份数量与计划不一致。",
    }]);
  }
  const analysis = analyzeSimulationPlan(plan.value, input.snapshot, input.limits ?? createDefaultPlanLimits());
  if (!analysis.valid) throw new TaskAcceptanceError("INVALID_PLAN", analysis.issues);
  const unsupported = plan.value.move_list.flatMap((action, index) => action.action === "等待" ? [] : [{
    path: `/move_list/${index}/action`, code: "UNSUPPORTED_ACTION", message: "当前受理入口仅支持等待动作。",
  }]);
  if (unsupported.length > 0) throw new TaskAcceptanceError("UNSUPPORTED_ACTION", unsupported);
  const timestamp = new Date(context.now_ms).toISOString();
  const draft: Extract<TaskBusinessCommit, { event_type: "task_accepted" }> = {
    event_type: "task_accepted", correlation: { ...context.correlation }, commit_id: context.commit_id,
    input_event_ids: [], settlement_keys: [], changes: [{
      entity_kind: "task", entity_id: context.task_id, expected_version: 0,
      replacement: { entity_kind: "task", entity_id: context.task_id, version: 1, value: {
        schema_version: 1, task_id: context.task_id, mock: true, status: "accepted",
        task_version: 1, plan_revision: 1, progress_seq: 0, action_index: 0,
        plan: analysis.value.fixed_plan, snapshot: structuredClone(input.snapshot), action_ids: [...context.action_ids],
        acceptance_resources: createEmptyTaskAcceptanceResources(),
        progress: null, pause: null, inflight_unit: null, budgets: [], created_at: timestamp, updated_at: timestamp,
        started_at: null, finished_at: null, cancel_intent: false,
      } },
    }],
    payload: { operation: "accept", phase: null, action_result: null, submitted_plan: structuredClone(plan.value) },
  };
  if (!validateDraft(draft).valid) throw new Error("受理候选不符合闭合任务模型。");
  return draft;
}
