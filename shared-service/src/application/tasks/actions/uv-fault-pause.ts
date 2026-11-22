import type { SavedDeviceFact } from "../../../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { buildTaskFaultPause, type TaskFaultPauseIdentity } from "../core/task-fault-pause.js";
import { uvActiveUnit, uvSettlementStatus } from "./uv-task-control.js";

export function uvFaultUnit(task: SimulationTaskEntity) {
  const { value } = task, unit = uvActiveUnit(value), action_id = value.action_ids[value.action_index];
  if (!unit || !action_id || uvSettlementStatus(value, action_id) === null) return null;
  return unit;
}
export function prepareUvFaultPause(task: SimulationTaskEntity, fact: SavedDeviceFact, identity: TaskFaultPauseIdentity) {
  const unit = uvFaultUnit(task);
  return unit && buildTaskFaultPause(task, unit, fact, identity);
}
