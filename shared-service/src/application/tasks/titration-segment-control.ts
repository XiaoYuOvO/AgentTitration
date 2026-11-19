import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { RefillStage } from "../../../../contracts/src/titration-progress.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { deviceBoundaryControl, isManualBoundaryPause } from "./device-boundary-task-control.js";

function intakeTransfer(task: SimulationTaskEntity, refillStage: RefillStage) {
  const { progress } = task.value;
  if (progress?.action !== ActionType.Titrate || progress.completed || progress.dose_epoch !== null) return null;
  if (progress.stage !== TitrationStage.Aspirate && !(progress.stage === TitrationStage.Refill && progress.refill_stage === refillStage)) return null;
  return progress.transfer_progress?.direction === TransferDirection.Aspirate ? progress.transfer_progress : null;
}

export function titrationActiveIntake(task: SimulationTaskEntity) {
  const { inflight_unit: unit, progress } = task.value;
  if (unit?.kind !== ExecutionUnitKind.Device || unit.command.operation !== NativeOperation.PumpMove || unit.command.params.pump !== DeviceResource.Syringe) return null;
  const transfer = intakeTransfer(task, RefillStage.Aspirate);
  return transfer?.stage === TransferStage.Pump && transfer.pending_unit_id === unit.unit_id && progress?.pending_unit_id === unit.unit_id ? unit : null;
}

export function titrationPausedIntake(task: SimulationTaskEntity): boolean {
  const transfer = intakeTransfer(task, RefillStage.LiftAfter);
  return transfer?.stage === TransferStage.LiftAfter && transfer.pending_unit_id === null
    && transfer.confirmed_steps === transfer.selected_steps && isManualBoundaryPause(task, ActionType.Titrate);
}

export const prepareTitrationIntakeControl = deviceBoundaryControl({
  action: ActionType.Titrate, unit: titrationActiveIntake, paused: titrationPausedIntake,
});

export function titrationActiveSegment({ value }: SimulationTaskEntity) {
  const { progress, inflight_unit: unit } = value;
  if (unit?.kind !== ExecutionUnitKind.Device || unit.command.operation !== NativeOperation.PumpMove) return null;
  if (progress?.action !== ActionType.Titrate || progress.stage !== TitrationStage.Vision || progress.dose_epoch !== null) return null;
  return progress.pending_unit_id === unit.unit_id && progress.active_segment?.unit_id === unit.unit_id
    && progress.active_segment.operation_id === unit.operation_id ? unit : null;
}

export const prepareTitrationSegmentControl = deviceBoundaryControl({
  action: ActionType.Titrate, unit: titrationActiveSegment, paused: () => false,
});
