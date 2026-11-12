import { randomUUID } from "node:crypto";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { fixtureId } from "./action-context.js";
import { createAddInspectionInput } from "./add-inspection.js";

export function dropwiseInspectionIdentity() { return { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: randomUUID(), pause_id: randomUUID(), correlation: { request_id: randomUUID() } }; }
export function createDropwiseInspectionInput(numerator = "0", denominator = "1", source_id = fixtureId(41)): ActionContext {
  const base = createAddInspectionInput(), path = base.device.value.liquid_path;
  if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known dropwise contents required.");
  return { ...base, task: { ...base.task, value: { ...base.task.value,
    plan: { move_list: [{ action: ActionType.Dropwise, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.000575, target_tube: 0, post_clean_count: 0 }], initial_volumes_ml: { "0": 0 } },
    budgets: base.task.value.budgets.map(budget => ({ ...budget, budget_nl: "575" })) } },
    device: { ...base.device, value: { ...base.device.value, liquid_path: { ...path, syringe_contents: { ...path.syringe_contents,
      value: { volume_nl: { numerator, denominator }, source_id: BigInt(numerator) === 0n ? null : source_id, batch_id: BigInt(numerator) === 0n ? null : fixtureId(51) } } } } } };
}
