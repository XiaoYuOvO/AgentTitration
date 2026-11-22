import { NativeOperation } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { deviceBoundaryControl, isManualBoundaryPause } from "../core/device-boundary-task-control.js";
import { ShakeStage } from "../../../../../contracts/src/action-progress.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { sameValue } from "../../../domain/collections.js";

export function shakeActiveHalf(task: SimulationTaskEntity) {
  const { inflight_unit, progress } = task.value;
  if (inflight_unit?.kind !== ExecutionUnitKind.Device || inflight_unit.command.operation !== NativeOperation.RackMove) return null;
  return progress?.action === ActionType.Shake && progress.pending_unit_id === inflight_unit.unit_id ? inflight_unit : null;
}
export function shakePausedHalf(task: SimulationTaskEntity): boolean { return isManualBoundaryPause(task, ActionType.Shake); }
export function shakeIdleDwell(task: SimulationTaskEntity): boolean {
  const { status, progress, inflight_unit } = task.value;
  return status === TaskStatus.Running && inflight_unit === null && progress?.action === ActionType.Shake
    && progress.stage === ShakeStage.Dwell && progress.pending_unit_id === null && progress.deadline_at !== null;
}

export function shakeDwellControlChanged(before: SimulationTaskEntity, current: SimulationTaskEntity | null): current is SimulationTaskEntity {
  if (!current || !shakeIdleDwell(before) || current.version <= before.version || current.value.inflight_unit !== null
    || current.value.plan_revision !== before.value.plan_revision || !sameValue(current.value.progress, before.value.progress)) return false;
  return shakePausedHalf(current) || current.value.status === TaskStatus.Cancelled || shakeIdleDwell(current);
}

export const shakeBoundary = Object.freeze({ action: ActionType.Shake, unit: shakeActiveHalf, paused: shakePausedHalf, idle: shakeIdleDwell });
export const prepareShakeTaskControl = deviceBoundaryControl(shakeBoundary);
