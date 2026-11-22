import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { RefillStage } from "../../../../../contracts/src/titration-progress.js";
import { requireTitrationRefillState } from "./titration-refill-state.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TransferPositionError } from "../transfer/index.js";

const stages: Readonly<Record<TransferStage, RefillStage>> = Object.freeze({
  [TransferStage.Lift]: RefillStage.Lift, [TransferStage.Move]: RefillStage.Source,
  [TransferStage.Lower]: RefillStage.LowerSource, [TransferStage.Valve]: RefillStage.IntakeValve,
  [TransferStage.Pump]: RefillStage.Aspirate, [TransferStage.PostLift]: RefillStage.PostLift, [TransferStage.Done]: RefillStage.PostLift,
});
function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }
export function matchesTitrationSourcePhase(actionProgress: ActiveTitrationProgress, stage: TitrationStage.Source | TitrationStage.Aspirate): boolean {
  if (actionProgress.stage !== TitrationStage.Refill) return actionProgress.stage === stage;
  const refill = actionProgress.refill_stage;
  return refill !== null && (stage === TitrationStage.Source
    ? [RefillStage.Lift, RefillStage.Source, RefillStage.LowerSource, RefillStage.IntakeValve].includes(refill)
    : [RefillStage.Aspirate, RefillStage.PostLift].includes(refill));
}
export function refillSourceStage(actionProgress: ActiveTitrationProgress, transfer_stage: TransferStage): ActiveTitrationProgress["refill_stage"] {
  return actionProgress.stage === TitrationStage.Refill ? stages[transfer_stage] : actionProgress.refill_stage;
}
export function requireTitrationRefillSourceState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, actionProgress: ActiveTitrationProgress): void {
  requireTitrationRefillState(task, definition, actionProgress);
  check(actionProgress.transfer_progress !== null && actionProgress.refill_stage === stages[actionProgress.transfer_progress.stage]);
}
