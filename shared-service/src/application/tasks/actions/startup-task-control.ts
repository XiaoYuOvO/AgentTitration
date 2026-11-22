import { StartupStage } from "../../../../../contracts/src/action-progress.js";
import { PauseReason, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { NativeOperation } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { deviceBoundaryControl, isManualBoundaryPause } from "../core/device-boundary-task-control.js";

export function startupActiveArm(task: SimulationTaskEntity) {
  const { inflight_unit, progress } = task.value;
  if (inflight_unit?.kind !== ExecutionUnitKind.Device || ![NativeOperation.Arm, NativeOperation.Disarm, NativeOperation.Enable, NativeOperation.Home, NativeOperation.State].includes(inflight_unit.command.operation)) return null;
  return progress?.action === ActionType.Start && [StartupStage.Arm, StartupStage.Enable, StartupStage.Reference].includes(progress.stage)
    && progress.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}
export function startupPausedArm(task: SimulationTaskEntity): boolean {
  const { progress } = task.value;
  if (progress?.action !== ActionType.Start || progress.stage !== StartupStage.Inspect) return false;
  if (isManualBoundaryPause(task, ActionType.Start)) return true;
  const { pause, inflight_unit, status } = task.value;
  return status === TaskStatus.Paused && inflight_unit === null && progress.pending_unit_id === null
    && pause?.locked === false && pause.reason === PauseReason.DeviceNotReady && pause.action_id === progress.action_id;
}
export const startupBoundary = Object.freeze({ action: ActionType.Start, unit: startupActiveArm, paused: startupPausedArm });
export const prepareStartupControl = deviceBoundaryControl(startupBoundary);
