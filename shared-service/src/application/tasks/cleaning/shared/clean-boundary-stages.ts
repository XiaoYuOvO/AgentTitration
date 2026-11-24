import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../../contracts/src/execution-unit.js";

type Inflight = SimulationTaskEntity["value"]["inflight_unit"];

export function cleanControlledUnit(unit: Inflight, stage: CleanStage | undefined, syringeOnly = false): boolean {
  if (stage === CleanStage.ParallelDispense) return syringeOnly
    ? unit?.kind === ExecutionUnitKind.Device && unit.command.operation === NativeOperation.PumpMove && unit.command.params.pump === DeviceResource.Syringe
    : unit?.kind === ExecutionUnitKind.Parallel;
  if (unit?.kind !== ExecutionUnitKind.Device) return false;
  if (stage === CleanStage.Aspirate) {
    return unit.command.operation === NativeOperation.PumpMove && unit.command.params.pump === DeviceResource.Syringe;
  }
  if (stage === CleanStage.Waste) return unit.command.operation === NativeOperation.MoveXy;
  if (stage === CleanStage.Lift || stage === CleanStage.Lower || stage === CleanStage.PostLift) {
    return unit.command.operation === NativeOperation.MoveZ;
  }
  return unit.command.operation === NativeOperation.Valve && (stage === CleanStage.IntakeValve || stage === CleanStage.DispenseValve);
}

export function isCleanBoundaryStage(stage: CleanStage | undefined): boolean {
  return stage === CleanStage.Waste || stage === CleanStage.Lower || stage === CleanStage.IntakeValve || stage === CleanStage.Done
    || stage === CleanStage.Aspirate || stage === CleanStage.Settle || stage === CleanStage.ParallelDispense || stage === CleanStage.PostLift;
}

export function cleanSettlesControl(stage: CleanStage): boolean {
  return stage === CleanStage.Lift || stage === CleanStage.Waste || stage === CleanStage.Lower || stage === CleanStage.PostLift
    || stage === CleanStage.IntakeValve || stage === CleanStage.Aspirate || stage === CleanStage.DispenseValve || stage === CleanStage.ParallelDispense;
}
