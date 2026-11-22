import { AddStage, DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind, type DeviceUnit } from "../../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { isManualBoundaryPause } from "./device-boundary-task-control.js";

export function activeDrugPosition(operation: NativeOperation, stage: TransferStage, positioning: boolean, liftingAfter: boolean): boolean {
  if (operation === NativeOperation.MoveXy) return positioning && stage === TransferStage.Move;
  if (operation !== NativeOperation.MoveZ) return false;
  return positioning && (stage === TransferStage.Lift || stage === TransferStage.Lower) || liftingAfter && stage === TransferStage.PostLift;
}

export function isPausableTransferStage(transfer: TransferProgress): boolean {
  return transfer.stage === TransferStage.Move || transfer.stage === TransferStage.Lower || transfer.stage === TransferStage.Valve;
}

type DrugAction = ActionType.Add | ActionType.Dropwise;
const drugStages = { [ActionType.Add]: AddStage, [ActionType.Dropwise]: DropwiseStage } as const;

function currentTransfer(task: SimulationTaskEntity, action: DrugAction) {
  const progress = task.value.progress;
  if (progress?.action !== action || progress.completed || !progress.transfer_progress) return null;
  const stages = drugStages[action];
  return {
    progress,
    transfer: progress.transfer_progress,
    positioning: progress.stage === stages.Source || progress.stage === stages.Target,
    pumping: progress.stage === stages.Aspirate || progress.stage === stages.Dispense,
  };
}

function matchesDrugCommand(command: DeviceUnit["command"], current: NonNullable<ReturnType<typeof currentTransfer>>): boolean {
  const { transfer, positioning, pumping } = current;
  if (activeDrugPosition(command.operation, transfer.stage, positioning, pumping)) return true;
  if (command.operation === NativeOperation.Valve) return positioning && transfer.stage === TransferStage.Valve;
  return pumping && transfer.stage === TransferStage.Pump && command.operation === NativeOperation.PumpMove && command.params.pump === DeviceResource.Syringe;
}

export function activeDrugTransferBoundary(task: SimulationTaskEntity, action: DrugAction): DeviceUnit | null {
  const unit = task.value.inflight_unit;
  const current = currentTransfer(task, action);
  if (unit?.kind !== ExecutionUnitKind.Device || !current) return null;
  if (current.progress.pending_unit_id !== unit.unit_id || current.transfer.pending_unit_id !== unit.unit_id) return null;
  return matchesDrugCommand(unit.command, current) ? unit : null;
}

export function pausedDrugTransferBoundary(task: SimulationTaskEntity, action: DrugAction): boolean {
  const current = currentTransfer(task, action);
  if (!current || current.transfer.pending_unit_id !== null || !isManualBoundaryPause(task, action)) return false;
  const { transfer, positioning, pumping } = current;
  if (positioning) return isPausableTransferStage(transfer);
  if (!pumping) return false;
  if (transfer.stage === TransferStage.Pump) return transfer.confirmed_steps === "0";
  return (transfer.stage === TransferStage.PostLift || transfer.stage === TransferStage.Done) && transfer.confirmed_steps === transfer.selected_steps;
}
