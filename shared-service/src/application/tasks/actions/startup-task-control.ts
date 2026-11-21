import { StartupStage } from "../../../../../contracts/src/action-progress.js";
import { NativeOperation } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { deviceBoundaryControl, isManualBoundaryPause } from "../core/device-boundary-task-control.js";

export function startupActiveArm(task: SimulationTaskEntity) {
  const { inflight_unit, progress } = task.value;
  if (inflight_unit?.kind !== ExecutionUnitKind.Device || inflight_unit.command.operation !== NativeOperation.Arm) return null;
  return progress?.action === ActionType.Start && progress.stage === StartupStage.Arm
    && progress.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}
export function startupPausedArm(task: SimulationTaskEntity): boolean {
  const { progress } = task.value;
  return progress?.action === ActionType.Start && progress.stage === StartupStage.Inspect && isManualBoundaryPause(task, ActionType.Start);
}
export const prepareStartupControl = deviceBoundaryControl({ action: ActionType.Start, unit: startupActiveArm, paused: startupPausedArm });
