import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import type { TitrationProgress } from "../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { RefillStage } from "../../../../contracts/src/titration-progress.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TransferPositionError } from "./position-motion.js";
import { requireTitrationRefillState } from "./titration-refill-state.js";

type Parent = Extract<TitrationProgress, { completed: false }>;
type Stage = TransferStage.Lift | TransferStage.Move | TransferStage.Lower | TransferStage.Valve | TransferStage.Done;
const stages: Readonly<Record<Stage, RefillStage>> = Object.freeze({
  [TransferStage.Lift]: RefillStage.Target, [TransferStage.Move]: RefillStage.Target,
  [TransferStage.Lower]: RefillStage.LowerTarget, [TransferStage.Valve]: RefillStage.DispenseValve, [TransferStage.Done]: RefillStage.Done,
});
function isTargetStage(stage: TransferStage): stage is Stage { return Object.hasOwn(stages, stage); }
export function matchesTitrationTargetPhase(parent: Parent): boolean {
  return parent.stage === TitrationStage.Target || (parent.stage === TitrationStage.Refill
    && parent.refill_stage !== null && [RefillStage.Target, RefillStage.LowerTarget, RefillStage.DispenseValve].includes(parent.refill_stage));
}
export function refillTargetStage(parent: Parent, stage: TransferStage): Parent["refill_stage"] {
  if (parent.stage !== TitrationStage.Refill) return parent.refill_stage;
  if (!isTargetStage(stage)) throw new TransferPositionError();
  return stages[stage];
}
export function requireTitrationRefillTargetState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, parent: Parent): void {
  requireTitrationRefillState(task, definition, parent);
  const transfer = parent.transfer_progress;
  if (transfer === null || !isTargetStage(transfer.stage) || parent.refill_stage !== stages[transfer.stage]) throw new TransferPositionError();
}
