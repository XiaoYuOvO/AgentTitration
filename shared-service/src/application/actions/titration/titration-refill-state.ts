import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { RefillRequestPhase } from "../../../../../contracts/src/titration-progress.js";
import { findUnique, sameValue } from "../../../domain/collections.js";
import { nominalVolumeNl } from "../../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TransferPositionError } from "../transfer/index.js";
import { fixedTitrationProject, initialTitrationProgress } from "./titration-inspection-context.js";

function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
export function requireTitrationRefillState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, actionProgress: ActiveTitrationProgress): void {
  check(actionProgress.stage === TitrationStage.Refill && actionProgress.refill_request?.phase === RefillRequestPhase.Refilling);
  const initial = initialTitrationProgress(definition, { action_id: actionProgress.action_id, action_index: actionProgress.action_index,
    node_id: actionProgress.node_id, vision_session_id: actionProgress.vision_session_id }, task.value.plan_revision);
  const effectiveBudget = task.value.plan_revision === 1 ? initial.budget_nl : actionProgress.budget_nl;
  check(sameValue(actionProgress, { ...initial, stage: actionProgress.stage, node_index: actionProgress.node_index, budget_nl: effectiveBudget, used_steps: actionProgress.used_steps,
    refill_request: actionProgress.refill_request, refill_stage: actionProgress.refill_stage,
    dependency_versions: actionProgress.dependency_versions, transfer_progress: actionProgress.transfer_progress }));
  const calibration = definition.snapshot.calibrations.SYRINGE;
  const budget = findUnique(task.value.budgets, value => value.action_id === actionProgress.action_id && value.action_index === actionProgress.action_index);
  check(budget !== undefined && budget.budget_nl === actionProgress.budget_nl && budget.used_steps === actionProgress.used_steps
    && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version
    && task.value.budgets.every(value => value.reserved_steps === "0"));
  const used = nominalVolumeNl(BigInt(actionProgress.used_steps), calibration);
  check(BigInt(used.numerator) <= BigInt(actionProgress.budget_nl) * BigInt(used.denominator));
  const action = definition.plan.move_list[actionProgress.action_index];
  check(action?.action === actionProgress.action); fixedTitrationProject(definition, action);
}
