import { NativeOperation } from "../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { deviceBoundaryControl, isManualBoundaryPause } from "./device-boundary-task-control.js";

export function shakeActiveHalf(task: SimulationTaskEntity) {
  const { inflight_unit, progress } = task.value;
  if (inflight_unit?.kind !== ExecutionUnitKind.Device || inflight_unit.command.operation !== NativeOperation.RackMove) return null;
  return progress?.action === ActionType.Shake && progress.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}
export function shakePausedHalf(task: SimulationTaskEntity): boolean { return isManualBoundaryPause(task, ActionType.Shake); }
export const prepareShakeTaskControl = deviceBoundaryControl({ action: ActionType.Shake, unit: shakeActiveHalf, paused: shakePausedHalf });
