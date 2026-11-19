import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import type { TitrationProgress } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { RefillRequestPhase, RefillStage } from "../../../../contracts/src/titration-progress.js";
import { findUnique, sameValue } from "../../domain/collections.js";
import { nominalVolumeNl } from "../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TransferPositionError } from "./position-motion.js";
import { fixedTitrationProject, initialTitrationProgress } from "./titration-inspection-context.js";

type Parent = Extract<TitrationProgress, { completed: false }>;
const stages: Readonly<Record<TransferStage, RefillStage>> = Object.freeze({
  [TransferStage.Lift]: RefillStage.Lift, [TransferStage.Move]: RefillStage.Source,
  [TransferStage.Lower]: RefillStage.LowerSource, [TransferStage.Valve]: RefillStage.IntakeValve,
  [TransferStage.Pump]: RefillStage.Aspirate, [TransferStage.LiftAfter]: RefillStage.LiftAfter, [TransferStage.Done]: RefillStage.LiftAfter,
});
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
export function matchesTitrationSourcePhase(parent: Parent, stage: TitrationStage.Source | TitrationStage.Aspirate): boolean {
  if (parent.stage !== TitrationStage.Refill) return parent.stage === stage;
  const refill = parent.refill_stage;
  return refill !== null && (stage === TitrationStage.Source
    ? [RefillStage.Lift, RefillStage.Source, RefillStage.LowerSource, RefillStage.IntakeValve].includes(refill)
    : [RefillStage.Aspirate, RefillStage.LiftAfter].includes(refill));
}
export function refillSourceStage(parent: Parent, transfer_stage: TransferStage): Parent["refill_stage"] {
  return parent.stage === TitrationStage.Refill ? stages[transfer_stage] : parent.refill_stage;
}
export function requireTitrationRefillSourceState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, parent: Parent): void {
  check(parent.stage === TitrationStage.Refill && parent.refill_request?.phase === RefillRequestPhase.Refilling
    && parent.transfer_progress !== null && parent.refill_stage === stages[parent.transfer_progress.stage]);
  const initial = initialTitrationProgress(definition, { action_id: parent.action_id, action_index: parent.action_index,
    node_id: parent.node_id, vision_session_id: parent.vision_session_id }, task.value.plan_revision);
  check(sameValue(parent, { ...initial, stage: parent.stage, node_index: parent.node_index, used_steps: parent.used_steps,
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
