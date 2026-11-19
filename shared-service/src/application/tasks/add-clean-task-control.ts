import { AddStage } from "../../../../contracts/src/action-progress.js";
import { CleanStage, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { deviceBoundaryControl, isManualBoundaryPause } from "./device-boundary-task-control.js";

function nestedClean(task: SimulationTaskEntity) {
  const progress = task.value.progress;
  return progress?.action === ActionType.Add && (progress.stage === AddStage.PreClean || progress.stage === AddStage.PostClean) ? progress.clean_progress : null;
}
export function addActiveCleanGroup(task: SimulationTaskEntity) {
  const { inflight_unit, progress } = task.value, clean = nestedClean(task);
  if (inflight_unit?.kind !== ExecutionUnitKind.Parallel || clean?.stage !== CleanStage.ParallelDispense) return null;
  return clean.pending_unit_id === inflight_unit.unit_id && progress?.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}
export function addPausedCleanGroup(task: SimulationTaskEntity): boolean {
  const clean = nestedClean(task);
  return clean?.stage === CleanStage.LiftAfter && clean.pending_unit_id === null && isManualBoundaryPause(task, ActionType.Add);
}
function drugTransfer(task: SimulationTaskEntity) {
  const { progress } = task.value;
  return progress?.action === ActionType.Add && (progress.stage === AddStage.Aspirate || progress.stage === AddStage.Dispense)
    ? progress.transfer_progress : null;
}

export function addActiveBoundary(task: SimulationTaskEntity) {
  const clean = addActiveCleanGroup(task);
  if (clean) return clean;
  const { inflight_unit: unit, progress } = task.value, transfer = drugTransfer(task);
  if (unit?.kind !== ExecutionUnitKind.Device || unit.command.operation !== NativeOperation.PumpMove || unit.command.params.pump !== DeviceResource.Syringe) return null;
  return transfer?.stage === TransferStage.Pump && transfer.pending_unit_id === unit.unit_id && progress?.pending_unit_id === unit.unit_id ? unit : null;
}

export function addPausedBoundary(task: SimulationTaskEntity): boolean {
  if (addPausedCleanGroup(task)) return true;
  const transfer = drugTransfer(task);
  return transfer?.stage === TransferStage.LiftAfter && transfer.pending_unit_id === null
    && transfer.confirmed_steps === transfer.selected_steps && isManualBoundaryPause(task, ActionType.Add);
}

export const prepareAddBoundaryControl = deviceBoundaryControl({ action: ActionType.Add, unit: addActiveBoundary, paused: addPausedBoundary });
