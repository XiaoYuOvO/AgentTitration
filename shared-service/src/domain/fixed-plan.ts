import type { DeepReadonly } from "../../../contracts/src/common.js";
import type { Plan } from "../../../contracts/src/plan.js";
import type { FixedPlan } from "../../../contracts/src/simulation-task.js";

export function fillPlanDefaults(plan: DeepReadonly<Plan>): FixedPlan {
  const move_list = plan.move_list.map((action): FixedPlan["move_list"][number] => {
    switch (action.action) {
      case "添加": case "滴加": case "滴定":
        return { ...action, source: { ...action.source }, post_clean_count: action.post_clean_count ?? 0 };
      case "启动": case "清洗": case "加水": case "UV": case "振荡": case "等待":
        return { ...action };
    }
  });
  return { move_list, initial_volumes_ml: { ...(plan.initial_volumes_ml ?? {}) } };
}
