import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext, ActionIdentity } from "../../src/application/actions/action-command.js";
import { createAcceptanceResourcesFixture } from "./acceptance-resources.js";
import { fixtureId } from "./action-context.js";
import { createDropwiseInspectionInput } from "./dropwise-inspection.js";

export const titrationInspectionIdentity: ActionIdentity<ActionType.Titrate> = {
  action_id: fixtureId(201), action_index: 0, node_id: fixtureId(202), vision_session_id: fixtureId(301),
};

export function createTitrationInspectionInput(numerator = "0", denominator = "1", source_id = fixtureId(41)): ActionContext {
  const base = createDropwiseInspectionInput(numerator, denominator, source_id), acceptance_resources = createAcceptanceResourcesFixture();
  const project = acceptance_resources.projects[0], batch = acceptance_resources.batches[0];
  if (!project || !batch) throw new Error("Titration resources required.");
  batch.batch_id = fixtureId(51);
  return { ...base, task: { ...base.task, value: { ...base.task.value, acceptance_resources,
    action_ids: [titrationInspectionIdentity.action_id],
    plan: { move_list: [{ action: ActionType.Titrate, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.000575,
      target_tube: 0, post_clean_count: 0, vision_project_id: project.vision_project_id, vision_project_version: project.vision_project_version }],
    initial_volumes_ml: { "0": 0 } },
    budgets: base.task.value.budgets.map(budget => ({ ...budget, action_id: titrationInspectionIdentity.action_id, budget_nl: "575" })) } } };
}
