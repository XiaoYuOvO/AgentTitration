import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { EntityKind } from "../../../../../contracts/src/common.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { TaskCommitOperation } from "../../../../../contracts/src/task-commit.js";
import { PlanSchema } from "../../../../../contracts/src/plan.js";
import type { Plan } from "../../../../../contracts/src/plan.js";
import { TaskAcceptanceContextSchema } from "../../../../../contracts/src/plan-analysis.js";
import type { PlanAnalysis, TaskAcceptanceContext } from "../../../../../contracts/src/plan-analysis.js";
import type { SimulationSnapshot } from "../../../../../contracts/src/simulation-snapshot.js";
import { createDefaultPlanLimits } from "../../../../../contracts/src/snapshot-validation.js";
import type { PlanLimits } from "../../../../../contracts/src/snapshot-validation.js";
import { TaskAcceptedDraftSchema } from "../../../../../contracts/src/task-commit.js";
import { createEmptyTaskAcceptanceResources } from "../../../../../contracts/src/task-acceptance-resources.js";
import type { TaskAcceptanceResources } from "../../../../../contracts/src/task-acceptance-resources.js";
import type { TaskBusinessDraft } from "../../../../../contracts/src/task-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { SchemaIssue } from "../../../../../contracts/src/validation.js";
import { analyzeSimulationPlan } from "../../../domain/plan-analysis.js";
import { buildInitialTaskBudgets } from "../../../domain/initial-task-budgets.js";
import { analyzeTaskAcceptanceResources } from "../../../domain/task-acceptance-resources.js";

const validatePlan = createValidator(PlanSchema);
const validateContext = createValidator(TaskAcceptanceContextSchema);
const validateDraft = createValidator(TaskAcceptedDraftSchema);
export enum TaskAcceptanceErrorCode {
  InvalidPlan = "INVALID_PLAN",
  InvalidContext = "INVALID_CONTEXT",
  InvalidSnapshot = "INVALID_SNAPSHOT",
  InvalidIdentity = "INVALID_IDENTITY",
  UnsupportedAction = "UNSUPPORTED_ACTION",
  InvalidResources = "INVALID_RESOURCES",
  InvalidPreflight = "INVALID_PREFLIGHT",
}
export class TaskAcceptanceError extends Error {
  constructor(readonly code: TaskAcceptanceErrorCode, readonly issues: readonly SchemaIssue[]) {
    super({ INVALID_PLAN: "计划未通过校验。", INVALID_CONTEXT: "受理上下文无效。", INVALID_SNAPSHOT: "模拟快照无效。",
      INVALID_IDENTITY: "受理身份关联不一致。", UNSUPPORTED_ACTION: "当前受理入口仅支持等待动作。",
      INVALID_RESOURCES: "受理资源输入无效。", INVALID_PREFLIGHT: "计划与受理资源未通过校验。" }[code]);
    this.name = "TaskAcceptanceError";
  }
}
export type TaskAcceptanceInput = Readonly<{
  submitted_plan: unknown; snapshot: SimulationSnapshot; context: unknown; limits?: PlanLimits;
}>;

type AcceptedDraft = Extract<TaskBusinessDraft, { event_type: JournalEventType.TaskAccepted }>;

function validateAcceptanceInput(input: TaskAcceptanceInput): { plan: Plan; context: TaskAcceptanceContext } {
  const plan = validatePlan(input.submitted_plan);
  if (!plan.valid) throw new TaskAcceptanceError(TaskAcceptanceErrorCode.InvalidPlan, plan.issues);
  const checked = validateContext(input.context);
  if (!checked.valid) throw new TaskAcceptanceError(TaskAcceptanceErrorCode.InvalidContext, checked.issues.map((issue) => ({ ...issue, path: `/context${issue.path}` })));
  const context = checked.value;
  if (context.task_id !== context.correlation.task_id || context.action_ids.length !== plan.value.move_list.length) {
    throw new TaskAcceptanceError(TaskAcceptanceErrorCode.InvalidIdentity, [{
      path: context.task_id !== context.correlation.task_id ? "/context/correlation/task_id" : "/context/action_ids",
      code: TaskAcceptanceErrorCode.InvalidIdentity, message: "任务关联或动作身份数量与计划不一致。",
    }]);
  }
  return { plan: plan.value, context };
}

export function buildTaskAcceptance(input: TaskAcceptanceInput): AcceptedDraft {
  const { plan, context } = validateAcceptanceInput(input);
  const analysis = analyzeSimulationPlan(plan, input.snapshot, input.limits ?? createDefaultPlanLimits());
  if (!analysis.valid) throw new TaskAcceptanceError(TaskAcceptanceErrorCode.InvalidPlan, analysis.issues);
  const unsupported = plan.move_list.flatMap((action, index) => action.action === ActionType.Wait ? [] : [{
    path: `/move_list/${index}/action`, code: TaskAcceptanceErrorCode.UnsupportedAction, message: "当前受理入口仅支持等待动作。",
  }]);
  if (unsupported.length > 0) throw new TaskAcceptanceError(TaskAcceptanceErrorCode.UnsupportedAction, unsupported);
  return assembleAcceptance(input, plan, context, analysis.value, createEmptyTaskAcceptanceResources());
}

export function buildResourceTaskAcceptance(input: TaskAcceptanceInput & { resources: TaskAcceptanceResources }): AcceptedDraft {
  const { plan, context } = validateAcceptanceInput(input);
  const preflight = analyzeTaskAcceptanceResources(plan, input.snapshot, input.resources, input.limits ?? createDefaultPlanLimits());
  if (!preflight.valid) throw new TaskAcceptanceError(TaskAcceptanceErrorCode.InvalidPreflight, preflight.issues);
  return assembleAcceptance(input, plan, context, preflight.value.analysis, preflight.value.resources);
}

function assembleAcceptance(
  input: TaskAcceptanceInput, plan: Plan, context: TaskAcceptanceContext, analysis: PlanAnalysis, resources: TaskAcceptanceResources,
): AcceptedDraft {
  const timestamp = new Date(context.now_ms).toISOString();
  const draft: AcceptedDraft = {
    event_type: JournalEventType.TaskAccepted, correlation: { ...context.correlation }, commit_id: context.commit_id,
    input_event_ids: [], settlement_keys: [], changes: [{
      entity_kind: EntityKind.Task, entity_id: context.task_id, expected_version: 0,
      replacement: { entity_kind: EntityKind.Task, entity_id: context.task_id, version: 1, value: {
        schema_version: 1, task_id: context.task_id, mock: true, status: TaskStatus.Accepted,
        task_version: 1, plan_revision: 1, progress_seq: 0, action_index: 0,
        plan: analysis.fixed_plan, snapshot: structuredClone(input.snapshot), action_ids: [...context.action_ids],
        acceptance_resources: resources,
        progress: null, pause: null, inflight_unit: null, budgets: buildInitialTaskBudgets(analysis, context.action_ids),
        created_at: timestamp, updated_at: timestamp,
        started_at: null, finished_at: null, cancel_intent: false,
      } },
    }],
    payload: { operation: TaskCommitOperation.Accept, phase: null, action_result: null, submitted_plan: structuredClone(plan) },
  };
  if (!validateDraft(draft).valid) throw new Error("受理候选不符合闭合任务模型。");
  const change = draft.changes[0];
  return { ...draft, changes: [{ ...change, replacement: ValidatedTaskDefinition.accepted(change.replacement).task }] };
}
