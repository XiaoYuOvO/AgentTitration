import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { RefillStage } from "../../../../../contracts/src/titration-progress.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TransferPositionError } from "../transfer/index.js";
import { requireTitrationRefillState } from "./titration-refill-state.js";

type Stage = TransferStage.Lift | TransferStage.Move | TransferStage.Lower | TransferStage.Valve | TransferStage.Done;
const stages: Readonly<Record<Stage, RefillStage>> = Object.freeze({
  [TransferStage.Lift]: RefillStage.Target, [TransferStage.Move]: RefillStage.Target,
  [TransferStage.Lower]: RefillStage.LowerTarget, [TransferStage.Valve]: RefillStage.DispenseValve, [TransferStage.Done]: RefillStage.Done,
});
function isTargetStage(stage: TransferStage): stage is Stage { return Object.hasOwn(stages, stage); }
export function matchesTitrationTargetPhase(actionProgress: ActiveTitrationProgress): boolean {
  return actionProgress.stage === TitrationStage.Target || (actionProgress.stage === TitrationStage.Refill
    && actionProgress.refill_stage !== null && [RefillStage.Target, RefillStage.LowerTarget, RefillStage.DispenseValve].includes(actionProgress.refill_stage));
}
export function refillTargetStage(actionProgress: ActiveTitrationProgress, stage: TransferStage): ActiveTitrationProgress["refill_stage"] {
  if (actionProgress.stage !== TitrationStage.Refill) return actionProgress.refill_stage;
  if (!isTargetStage(stage)) throw new TransferPositionError();
  return stages[stage];
}
export function requireTitrationRefillTargetState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, actionProgress: ActiveTitrationProgress): void {
  requireTitrationRefillState(task, definition, actionProgress);
  const transfer = actionProgress.transfer_progress;
  if (transfer === null || !isTargetStage(transfer.stage) || actionProgress.refill_stage !== stages[transfer.stage]) throw new TransferPositionError();
}
