import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { deviceBoundaryControl, isManualBoundaryPause } from "./device-boundary-task-control.js";

export function cleanActiveGroup(task: SimulationTaskEntity) {
  const { inflight_unit, progress } = task.value;
  if (inflight_unit?.kind !== ExecutionUnitKind.Parallel || progress?.action !== ActionType.Clean) return null;
  return progress.stage === CleanStage.ParallelDispense && progress.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}
export function cleanPausedGroup(task: SimulationTaskEntity): boolean {
  const { progress } = task.value;
  return progress?.action === ActionType.Clean && progress.stage === CleanStage.LiftAfter && isManualBoundaryPause(task, ActionType.Clean);
}
export const prepareStandaloneCleanControl = deviceBoundaryControl({ action: ActionType.Clean, unit: cleanActiveGroup, paused: cleanPausedGroup });
