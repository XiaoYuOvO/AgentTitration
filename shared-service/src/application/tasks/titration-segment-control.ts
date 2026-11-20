import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { RefillRequestPhase, RefillStage } from "../../../../contracts/src/titration-progress.js";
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

function valveTransfer(task: SimulationTaskEntity) {
  const { progress } = task.value;
  if (progress?.action !== ActionType.Titrate || progress.completed || progress.dose_epoch !== null || !progress.transfer_progress) return null;
  return { progress, transfer: progress.transfer_progress };
}

function titrationActiveValve(task: SimulationTaskEntity) {
  const current = valveTransfer(task), { inflight_unit: unit } = task.value;
  if (!current || unit?.kind !== ExecutionUnitKind.Device || unit.command.operation !== NativeOperation.Valve) return null;
  const { progress, transfer } = current;
  if (transfer.stage !== TransferStage.Valve || transfer.pending_unit_id !== unit.unit_id || progress.pending_unit_id !== unit.unit_id) return null;
  const intake = transfer.direction === TransferDirection.Aspirate;
  const parent = intake ? TitrationStage.Source : TitrationStage.Target;
  const refill = intake ? RefillStage.IntakeValve : RefillStage.DispenseValve;
  return progress.stage === parent || (progress.stage === TitrationStage.Refill && progress.refill_stage === refill) ? unit : null;
}

function titrationPausedValve(task: SimulationTaskEntity): boolean {
  const current = valveTransfer(task);
  if (!current || !isManualBoundaryPause(task, ActionType.Titrate) || task.value.pause?.required_items.length !== 0) return false;
  const { progress, transfer } = current;
  if (transfer.pending_unit_id !== null) return false;
  if (transfer.direction === TransferDirection.Aspirate) {
    return transfer.stage === TransferStage.Pump && transfer.confirmed_steps === "0"
      && (progress.stage === TitrationStage.Aspirate || (progress.stage === TitrationStage.Refill && progress.refill_stage === RefillStage.Aspirate));
  }
  return transfer.stage === TransferStage.Done && (progress.stage === TitrationStage.Vision
    || (progress.stage === TitrationStage.Refill && progress.refill_stage === RefillStage.Done && progress.refill_request?.phase === RefillRequestPhase.Ready));
}

export const prepareTitrationIntakeControl = deviceBoundaryControl({
  action: ActionType.Titrate, unit: titrationActiveIntake, paused: titrationPausedIntake,
});
const prepareTitrationValveControl = deviceBoundaryControl({
  action: ActionType.Titrate, unit: titrationActiveValve, paused: titrationPausedValve,
});

export function titrationTransferControl(task: SimulationTaskEntity) {
  if (titrationActiveIntake(task) || titrationPausedIntake(task)) return prepareTitrationIntakeControl;
  if (titrationActiveValve(task) || titrationPausedValve(task)) return prepareTitrationValveControl;
  return null;
}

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
