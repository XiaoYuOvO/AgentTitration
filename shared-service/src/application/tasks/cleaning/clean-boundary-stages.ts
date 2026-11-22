import { AddStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { ActionIdentity } from "../../actions/action-command.js";

type Inflight = SimulationTaskEntity["value"]["inflight_unit"];

type AddCleanRequest = Readonly<{ expected_task_version: number; identity: ActionIdentity<ActionType.Add> }>;
export function matchesAddPostCleanStage(task: SimulationTaskEntity, request: AddCleanRequest, stage: CleanStage): boolean {
  const progress = task.value.progress;
  if (progress?.action !== ActionType.Add || progress.completed || progress.stage !== AddStage.PostClean) return false;
  const clean = progress.clean_progress, { identity } = request;
  return task.value.task_version === request.expected_task_version && progress.action_id === identity.action_id
    && progress.action_index === identity.action_index && clean?.stage === stage && clean.node_id === identity.node_id;
}
export function cleanControlledUnit(unit: Inflight, stage: CleanStage | undefined): boolean {
  if (stage === CleanStage.ParallelDispense) return unit?.kind === ExecutionUnitKind.Parallel;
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
