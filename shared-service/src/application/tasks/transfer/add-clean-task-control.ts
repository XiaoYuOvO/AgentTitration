import { AddStage } from "../../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { activeDrugPosition, isPausableTransferStage } from "../core/drug-position-control.js";
import { cleanControlledUnit, isCleanBoundaryStage } from "../cleaning/clean-boundary-stages.js";
import { deviceBoundaryControl, isManualBoundaryPause } from "../core/device-boundary-task-control.js";

function nestedClean(task: SimulationTaskEntity) {
  const progress = task.value.progress;
  return progress?.action === ActionType.Add && (progress.stage === AddStage.PreClean || progress.stage === AddStage.PostClean) ? progress.clean_progress : null;
}
export function addActiveCleanBoundary(task: SimulationTaskEntity) {
  const { inflight_unit, progress } = task.value, clean = nestedClean(task);
  if (!inflight_unit || !clean || !cleanControlledUnit(inflight_unit, clean.stage)) return null;
  return clean.pending_unit_id === inflight_unit.unit_id && progress?.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}
export function addPausedCleanBoundary(task: SimulationTaskEntity): boolean {
  const clean = nestedClean(task);
  return clean !== null && isCleanBoundaryStage(clean.stage) && clean.pending_unit_id === null && isManualBoundaryPause(task, ActionType.Add);
}
function drugTransfer(task: SimulationTaskEntity) {
  const { progress } = task.value;
  return progress?.action === ActionType.Add && !progress.completed ? progress : null;
}

export function addActiveBoundary(task: SimulationTaskEntity) {
  const clean = addActiveCleanBoundary(task);
  if (clean) return clean;
  const { inflight_unit: unit } = task.value, progress = drugTransfer(task);
  const transfer = progress?.transfer_progress;
  if (unit?.kind !== ExecutionUnitKind.Device || !transfer || progress.pending_unit_id !== unit.unit_id || transfer.pending_unit_id !== unit.unit_id) return null;
  if (activeDrugPosition(unit.command.operation, transfer.stage, progress.stage === AddStage.Source || progress.stage === AddStage.Target,
    progress.stage === AddStage.Aspirate || progress.stage === AddStage.Dispense)) return unit;
  if (unit.command.operation === NativeOperation.Valve) {
    return transfer.stage === TransferStage.Valve && (progress.stage === AddStage.Source || progress.stage === AddStage.Target) ? unit : null;
  }
  return unit.command.operation === NativeOperation.PumpMove && unit.command.params.pump === DeviceResource.Syringe
    && transfer.stage === TransferStage.Pump && (progress.stage === AddStage.Aspirate || progress.stage === AddStage.Dispense) ? unit : null;
}

export function addPausedBoundary(task: SimulationTaskEntity): boolean {
  if (addPausedCleanBoundary(task)) return true;
  const progress = drugTransfer(task), transfer = progress?.transfer_progress;
  if (!transfer || transfer.pending_unit_id !== null || !isManualBoundaryPause(task, ActionType.Add)) return false;
  if (progress.stage === AddStage.Source || progress.stage === AddStage.Target) return isPausableTransferStage(transfer);
  if (progress.stage !== AddStage.Aspirate && progress.stage !== AddStage.Dispense) return false;
  if (transfer.stage === TransferStage.Pump) return transfer.confirmed_steps === "0";
  return (transfer.stage === TransferStage.PostLift || transfer.stage === TransferStage.Done) && transfer.confirmed_steps === transfer.selected_steps;
}

export const addBoundary = Object.freeze({ action: ActionType.Add, unit: addActiveBoundary, paused: addPausedBoundary });
export const prepareAddBoundaryControl = deviceBoundaryControl(addBoundary);
