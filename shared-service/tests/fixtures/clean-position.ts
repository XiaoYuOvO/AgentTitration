import { CleanStage, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { initialAddProgress } from "../../src/application/actions/add-inspection-context.js";
import { AddInspectionDecisionKind, inspectAdd } from "../../src/application/actions/add-inspection.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { fixtureId } from "./action-context.js";
import { createWaterPositionContext } from "./water-position.js";

export function createCleanPositionContext(stage = CleanStage.Inspect): ActionContext {
  const base = createWaterPositionContext(stage === CleanStage.Waste || stage === CleanStage.Lower ? TransferStage.Move : TransferStage.Lift);
  const path = base.device.value.liquid_path; if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known path required.");
  const task: ActionContext["task"] = { ...base.task, value: { ...base.task.value, progress: null,
    plan: { move_list: [{ action: ActionType.Add, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.0025, target_tube: 0, post_clean_count: 2 }], initial_volumes_ml: { "0": 0 } },
    budgets: base.task.value.budgets.map(budget => ({ ...budget, reserved_steps: "0" })) } };
  const fixed = ValidatedTaskDefinition.create(task); if (!fixed) throw new Error("Fixed add required.");
  const input: ActionContext = { ...base, task: { ...task, value: { ...task.value, progress: initialAddProgress(fixed, 0, fixtureId(202)) } },
    device: { ...base.device, value: { ...base.device.value, liquid_path: { ...path, skip_basis: null, last_source: null, last_completed_action: null,
      syringe_contents: { ...path.syringe_contents, value: { volume_nl: { numerator: "0", denominator: "7" }, source_id: null, batch_id: null } } } } } };
  const inspected = inspectAdd(input, fixtureId(230)), parent = inspected.next_progress;
  if (inspected.kind !== AddInspectionDecisionKind.Advance || parent.completed || !parent.clean_progress) throw new Error("Pre-clean required.");
  return { ...input, task: { ...input.task, value: { ...input.task.value, progress: { ...parent, clean_progress: { ...parent.clean_progress, stage } } } } };
}
