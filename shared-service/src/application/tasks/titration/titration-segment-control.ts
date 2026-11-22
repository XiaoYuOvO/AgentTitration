import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import { RefillRequestPhase, RefillStage, TitrationConclusion } from "../../../../../contracts/src/titration-progress.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { matchesTitrationSourcePhase } from "../../actions/titration-refill-source-state.js";
import { matchesTitrationTargetPhase } from "../../actions/titration-refill-target-state.js";
import { type DeviceBoundary, deviceBoundaryControl, isManualBoundaryPause } from "../core/device-boundary-task-control.js";
import { activeDrugPosition, isPausableTransferStage } from "../core/drug-position-control.js";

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
  const transfer = intakeTransfer(task, RefillStage.PostLift);
  return transfer?.stage === TransferStage.PostLift && transfer.pending_unit_id === null
    && transfer.confirmed_steps === transfer.selected_steps && isManualBoundaryPause(task, ActionType.Titrate);
}

function closedTransfer(task: SimulationTaskEntity) {
  const { progress } = task.value;
  if (progress?.action !== ActionType.Titrate || progress.completed || progress.dose_epoch !== null || !progress.transfer_progress) return null;
  return { progress, transfer: progress.transfer_progress };
}

function titrationActiveValve(task: SimulationTaskEntity) {
  const current = closedTransfer(task), { inflight_unit: unit } = task.value;
  if (!current || unit?.kind !== ExecutionUnitKind.Device || unit.command.operation !== NativeOperation.Valve) return null;
  const { progress, transfer } = current;
  if (transfer.stage !== TransferStage.Valve || transfer.pending_unit_id !== unit.unit_id || progress.pending_unit_id !== unit.unit_id) return null;
  const intake = transfer.direction === TransferDirection.Aspirate;
  const actionProgress = intake ? TitrationStage.Source : TitrationStage.Target;
  const refill = intake ? RefillStage.IntakeValve : RefillStage.DispenseValve;
  return progress.stage === actionProgress || (progress.stage === TitrationStage.Refill && progress.refill_stage === refill) ? unit : null;
}

function titrationPausedValve(task: SimulationTaskEntity): boolean {
  const current = closedTransfer(task);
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

const intakeBoundary: DeviceBoundary = { action: ActionType.Titrate, unit: titrationActiveIntake, paused: titrationPausedIntake };
export const prepareTitrationIntakeControl = deviceBoundaryControl(intakeBoundary);
const valveBoundary: DeviceBoundary = { action: ActionType.Titrate, unit: titrationActiveValve, paused: titrationPausedValve };

type Transfer = NonNullable<ReturnType<typeof closedTransfer>>;
function locating({ progress, transfer }: Transfer): boolean {
  return transfer.direction === TransferDirection.Aspirate
    ? matchesTitrationSourcePhase(progress, TitrationStage.Source)
    : matchesTitrationTargetPhase(progress);
}
function liftingAfterIntake({ progress, transfer }: Transfer): boolean {
  return transfer.direction === TransferDirection.Aspirate && matchesTitrationSourcePhase(progress, TitrationStage.Aspirate)
    && transfer.confirmed_steps === transfer.selected_steps;
}
function activePosition(task: SimulationTaskEntity) {
  const current = closedTransfer(task), { inflight_unit: unit } = task.value;
  if (!current || unit?.kind !== ExecutionUnitKind.Device) return null;
  const { progress, transfer } = current;
  if (progress.pending_unit_id !== unit.unit_id || transfer.pending_unit_id !== unit.unit_id) return null;
  return activeDrugPosition(unit.command.operation, transfer.stage, locating(current), liftingAfterIntake(current)) ? unit : null;
}
function pausedPosition(task: SimulationTaskEntity): boolean {
  const current = closedTransfer(task);
  if (!current || !isManualBoundaryPause(task, ActionType.Titrate) || current.transfer.pending_unit_id !== null) return false;
  return locating(current) && isPausableTransferStage(current.transfer)
    || liftingAfterIntake(current) && current.transfer.stage === TransferStage.Done;
}
const positionBoundary: DeviceBoundary = { action: ActionType.Titrate, unit: activePosition, paused: pausedPosition };

function endpointLiftProgress(task: SimulationTaskEntity) {
  const { progress } = task.value;
  if (progress?.action !== ActionType.Titrate || progress.completed || progress.stage !== TitrationStage.PostClean) return null;
  return progress.endpoint?.conclusion === TitrationConclusion.Completed && progress.clean_progress === null ? progress : null;
}
function activeEndpointLift(task: SimulationTaskEntity) {
  const progress = endpointLiftProgress(task), unit = task.value.inflight_unit;
  if (!progress || unit?.kind !== ExecutionUnitKind.Device || unit.command.operation !== NativeOperation.MoveZ) return null;
  const transfer = progress.transfer_progress;
  return progress.pending_unit_id === unit.unit_id && transfer?.pending_unit_id === unit.unit_id && transfer.stage === TransferStage.Done ? unit : null;
}
function pausedEndpointLift(task: SimulationTaskEntity): boolean {
  return endpointLiftProgress(task)?.transfer_progress === null && isManualBoundaryPause(task, ActionType.Titrate);
}
const endpointLiftBoundary: DeviceBoundary = { action: ActionType.Titrate, unit: activeEndpointLift, paused: pausedEndpointLift };
const transferBoundaries = [
  { scope: intakeBoundary, control: prepareTitrationIntakeControl },
  ...[valveBoundary, positionBoundary, endpointLiftBoundary].map(scope => ({ scope, control: deviceBoundaryControl(scope) })),
];
export function titrationTransferBoundary(task: SimulationTaskEntity) {
  return transferBoundaries.find(({ scope }) => scope.unit(task) !== null || scope.paused(task));
}
export function titrationTransferControl(task: SimulationTaskEntity) {
  return titrationTransferBoundary(task)?.control ?? null;
}

export function titrationActiveSegment({ value }: SimulationTaskEntity) {
  const { progress, inflight_unit: unit } = value;
  if (unit?.kind !== ExecutionUnitKind.Device || unit.command.operation !== NativeOperation.PumpMove) return null;
  if (progress?.action !== ActionType.Titrate || progress.stage !== TitrationStage.Vision || progress.dose_epoch !== null) return null;
  return progress.pending_unit_id === unit.unit_id && progress.active_segment?.unit_id === unit.unit_id
    && progress.active_segment.operation_id === unit.operation_id ? unit : null;
}

export const titrationSegmentBoundary: DeviceBoundary = {
  action: ActionType.Titrate, unit: titrationActiveSegment, paused: () => false,
};
export const prepareTitrationSegmentControl = deviceBoundaryControl(titrationSegmentBoundary);
