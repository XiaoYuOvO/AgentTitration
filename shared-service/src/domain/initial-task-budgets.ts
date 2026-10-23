import { TaskAcceptanceContextSchema } from "../../../contracts/src/plan-analysis.js";
import type { PlanAnalysis } from "../../../contracts/src/plan-analysis.js";
import type { TaskBudget } from "../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../contracts/src/validation.js";

const validateActionIds = createValidator(TaskAcceptanceContextSchema.properties.action_ids);
type InitialTaskBudget = TaskBudget & Readonly<{ used_steps: "0"; reserved_steps: "0" }>;

export function buildInitialTaskBudgets(analysis: PlanAnalysis, action_ids: readonly string[]): readonly InitialTaskBudget[] {
  if (!validateActionIds(action_ids).valid || action_ids.length !== analysis.fixed_plan.move_list.length) {
    throw new Error("初始预算动作身份无效。");
  }
  return analysis.liquid_actions.map<InitialTaskBudget>((action) => {
    const action_id = action_ids[action.action_index];
    if (action_id === undefined) throw new Error("分析动作身份下标无效。");
    return {
      action_id, action_index: action.action_index, budget_nl: action.requested_nl,
      used_steps: "0", reserved_steps: "0",
      calibration_id: action.calibration_id, calibration_version: action.calibration_version,
    };
  });
}
