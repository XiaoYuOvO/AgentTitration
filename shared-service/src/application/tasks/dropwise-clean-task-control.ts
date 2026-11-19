import { DropwiseStage } from "../../../../contracts/src/action-progress.js";
import { CleanStage, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { deviceBoundaryControl, isManualBoundaryPause } from "./device-boundary-task-control.js";

export function dropwiseActiveCleanGroup(task: SimulationTaskEntity) {
  const { progress, inflight_unit } = task.value;
  if (inflight_unit?.kind !== ExecutionUnitKind.Parallel || progress?.action !== ActionType.Dropwise || progress.stage !== DropwiseStage.PostClean) return null;
  const clean = progress.clean_progress;
  return clean?.stage === CleanStage.ParallelDispense && clean.pending_unit_id === inflight_unit.unit_id
    && progress.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}
export function dropwisePausedCleanGroup(task: SimulationTaskEntity): boolean {
  const { progress } = task.value;
  return progress?.action === ActionType.Dropwise && progress.stage === DropwiseStage.PostClean
    && progress.clean_progress?.stage === CleanStage.LiftAfter && progress.clean_progress.pending_unit_id === null
    && isManualBoundaryPause(task, ActionType.Dropwise);
}
function drugTransfer(task: SimulationTaskEntity) {
  const { progress } = task.value;
  return progress?.action === ActionType.Dropwise && (progress.stage === DropwiseStage.Aspirate || progress.stage === DropwiseStage.Dispense)
    ? progress.transfer_progress : null;
}

export function dropwiseActiveBoundary(task: SimulationTaskEntity) {
  const clean = dropwiseActiveCleanGroup(task);
  if (clean) return clean;
  const { inflight_unit: unit, progress } = task.value, transfer = drugTransfer(task);
  if (unit?.kind !== ExecutionUnitKind.Device || unit.command.operation !== NativeOperation.PumpMove || unit.command.params.pump !== DeviceResource.Syringe) return null;
  return transfer?.stage === TransferStage.Pump && transfer.pending_unit_id === unit.unit_id && progress?.pending_unit_id === unit.unit_id ? unit : null;
}

export function dropwisePausedBoundary(task: SimulationTaskEntity): boolean {
  if (dropwisePausedCleanGroup(task)) return true;
  const transfer = drugTransfer(task);
  return transfer?.stage === TransferStage.LiftAfter && transfer.pending_unit_id === null
    && transfer.confirmed_steps === transfer.selected_steps && isManualBoundaryPause(task, ActionType.Dropwise);
}

export const prepareDropwiseBoundaryControl = deviceBoundaryControl({ action: ActionType.Dropwise, unit: dropwiseActiveBoundary, paused: dropwisePausedBoundary });
