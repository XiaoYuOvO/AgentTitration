import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";

type Inflight = SimulationTaskEntity["value"]["inflight_unit"];
export function cleanControlledUnit(unit: Inflight, stage: CleanStage | undefined): boolean {
  if (stage === CleanStage.ParallelDispense) return unit?.kind === ExecutionUnitKind.Parallel;
  return unit?.kind === ExecutionUnitKind.Device && unit.command.operation === NativeOperation.Valve
    && (stage === CleanStage.IntakeValve || stage === CleanStage.DispenseValve);
}

export function isCleanBoundaryStage(stage: CleanStage | undefined): boolean {
  return stage === CleanStage.Aspirate || stage === CleanStage.ParallelDispense || stage === CleanStage.LiftAfter;
}

export function cleanSettlesControl(stage: CleanStage): boolean {
  return stage === CleanStage.IntakeValve || stage === CleanStage.DispenseValve || stage === CleanStage.ParallelDispense;
}
