import { NativeOperation } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import type { SavedDeviceFact } from "../../../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { buildTaskFaultPause, type TaskFaultPauseIdentity } from "../core/task-fault-pause.js";

export function positionFaultUnit(task: SimulationTaskEntity) {
  const { inflight_unit: unit, status } = task.value;
  if (unit?.kind !== ExecutionUnitKind.Device) return null;
  const { operation } = unit.command;
  if (operation !== NativeOperation.MoveXy && operation !== NativeOperation.MoveZ && operation !== NativeOperation.RackMove) return null;
  if (status !== TaskStatus.Running && status !== TaskStatus.Pausing && status !== TaskStatus.Cancelling) return null;
  return unit;
}
export function preparePositionFaultPause(task: SimulationTaskEntity, fact: SavedDeviceFact, identity: TaskFaultPauseIdentity) {
  const unit = positionFaultUnit(task);
  return unit && buildTaskFaultPause(task, unit, fact, identity);
}
