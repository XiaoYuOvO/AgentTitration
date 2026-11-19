import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import type { TitrationProgress } from "../../../../contracts/src/action-progress.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { RefillRequestPhase } from "../../../../contracts/src/titration-progress.js";
import { findUnique, sameValue } from "../../domain/collections.js";
import { nominalVolumeNl } from "../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TransferPositionError } from "./position-motion.js";
import { fixedTitrationProject, initialTitrationProgress } from "./titration-inspection-context.js";

type Parent = Extract<TitrationProgress, { completed: false }>;
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
export function requireTitrationRefillState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, parent: Parent): void {
  check(parent.stage === TitrationStage.Refill && parent.refill_request?.phase === RefillRequestPhase.Refilling);
  const initial = initialTitrationProgress(definition, { action_id: parent.action_id, action_index: parent.action_index,
    node_id: parent.node_id, vision_session_id: parent.vision_session_id }, task.value.plan_revision);
  const effectiveBudget = task.value.plan_revision === 1 ? initial.budget_nl : parent.budget_nl;
  check(sameValue(parent, { ...initial, stage: parent.stage, node_index: parent.node_index, budget_nl: effectiveBudget, used_steps: parent.used_steps,
    refill_request: parent.refill_request, refill_stage: parent.refill_stage,
    dependency_versions: parent.dependency_versions, transfer_progress: parent.transfer_progress }));
  const calibration = definition.snapshot.calibrations.SYRINGE;
  const budget = findUnique(task.value.budgets, value => value.action_id === parent.action_id && value.action_index === parent.action_index);
  check(budget !== undefined && budget.budget_nl === parent.budget_nl && budget.used_steps === parent.used_steps
    && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version
    && task.value.budgets.every(value => value.reserved_steps === "0"));
  const used = nominalVolumeNl(BigInt(parent.used_steps), calibration);
  check(BigInt(used.numerator) <= BigInt(parent.budget_nl) * BigInt(used.denominator));
  const action = definition.plan.move_list[parent.action_index];
  check(action?.action === parent.action); fixedTitrationProject(task, definition, action);
}
