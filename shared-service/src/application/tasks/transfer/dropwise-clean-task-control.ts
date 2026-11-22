import { PauseReason, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStage, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { activeDrugPosition, isPausableTransferStage } from "../core/drug-position-control.js";
import { cleanControlledUnit, isCleanBoundaryStage } from "../cleaning/clean-boundary-stages.js";
import { deviceBoundaryControl, isManualBoundaryPause } from "../core/device-boundary-task-control.js";

export function dropwiseActiveCleanBoundary(task: SimulationTaskEntity) {
  const { progress, inflight_unit } = task.value;
  if (!inflight_unit || progress?.action !== ActionType.Dropwise || progress.stage !== DropwiseStage.PostClean) return null;
  const clean = progress.clean_progress;
  return clean && cleanControlledUnit(inflight_unit, clean.stage) && clean.pending_unit_id === inflight_unit.unit_id
    && progress.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}
export function dropwisePausedCleanBoundary(task: SimulationTaskEntity): boolean {
  const { progress } = task.value;
  return progress?.action === ActionType.Dropwise && progress.stage === DropwiseStage.PostClean
    && progress.clean_progress !== null && isCleanBoundaryStage(progress.clean_progress.stage) && progress.clean_progress.pending_unit_id === null
    && isManualBoundaryPause(task, ActionType.Dropwise);
}
function drugTransfer(task: SimulationTaskEntity) {
  const { progress } = task.value;
  return progress?.action === ActionType.Dropwise && !progress.completed ? progress : null;
}

export function dropwiseActiveBoundary(task: SimulationTaskEntity) {
  const clean = dropwiseActiveCleanBoundary(task);
  if (clean) return clean;
  const { inflight_unit: unit } = task.value, progress = drugTransfer(task);
  const transfer = progress?.transfer_progress;
  if (unit?.kind !== ExecutionUnitKind.Device || !transfer || progress.pending_unit_id !== unit.unit_id || transfer.pending_unit_id !== unit.unit_id) return null;
  if (activeDrugPosition(unit.command.operation, transfer.stage, progress.stage === DropwiseStage.Source || progress.stage === DropwiseStage.Target,
    progress.stage === DropwiseStage.Aspirate || progress.stage === DropwiseStage.Dispense)) return unit;
  if (unit.command.operation === NativeOperation.Valve) {
    return transfer.stage === TransferStage.Valve && (progress.stage === DropwiseStage.Source || progress.stage === DropwiseStage.Target) ? unit : null;
  }
  return unit.command.operation === NativeOperation.PumpMove && unit.command.params.pump === DeviceResource.Syringe
    && transfer.stage === TransferStage.Pump && (progress.stage === DropwiseStage.Aspirate || progress.stage === DropwiseStage.Dispense) ? unit : null;
}

export function dropwiseResiduePause(task: SimulationTaskEntity): boolean {
  const { status, progress, pause, inflight_unit } = task.value;
  return status === TaskStatus.Paused && pause?.reason === PauseReason.ResidueRemaining && !pause.locked
    && progress?.action === ActionType.Dropwise && !progress.completed && pause.action_id === progress.action_id
    && progress.stage === DropwiseStage.PostClean && progress.clean_progress?.stage === CleanStage.Inspect && inflight_unit === null;
}
export function dropwisePausedBoundary(task: SimulationTaskEntity): boolean {
  if (dropwisePausedCleanBoundary(task) || dropwiseResiduePause(task)) return true;
  const progress = drugTransfer(task), transfer = progress?.transfer_progress;
  if (!transfer || transfer.pending_unit_id !== null || !isManualBoundaryPause(task, ActionType.Dropwise)) return false;
  if (progress.stage === DropwiseStage.Source || progress.stage === DropwiseStage.Target) return isPausableTransferStage(transfer);
  if (progress.stage !== DropwiseStage.Aspirate && progress.stage !== DropwiseStage.Dispense) return false;
  if (transfer.stage === TransferStage.Pump) return transfer.confirmed_steps === "0";
  return (transfer.stage === TransferStage.PostLift || transfer.stage === TransferStage.Done) && transfer.confirmed_steps === transfer.selected_steps;
}

export const dropwiseBoundary = Object.freeze({ action: ActionType.Dropwise, unit: dropwiseActiveBoundary, paused: dropwisePausedBoundary });
export const prepareDropwiseBoundaryControl = deviceBoundaryControl(dropwiseBoundary);
