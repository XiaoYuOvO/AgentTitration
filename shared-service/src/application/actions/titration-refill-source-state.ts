import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import type { TitrationProgress } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { RefillStage } from "../../../../contracts/src/titration-progress.js";
import { requireTitrationRefillState } from "./titration-refill-state.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TransferPositionError } from "./position-motion.js";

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
  requireTitrationRefillState(task, definition, parent);
  check(parent.transfer_progress !== null && parent.refill_stage === stages[parent.transfer_progress.stage]);
}
