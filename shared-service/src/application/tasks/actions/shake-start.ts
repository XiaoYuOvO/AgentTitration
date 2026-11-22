import { needsPositionActionStart, positionActionStart } from "../primitives/position-action-start.js";
import type { ActiveShakeProgress } from "../../../domain/active-action-progress.js";
import { ShakeStage } from "../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { immutableCopy } from "../../../domain/collections.js";
import { requirePosition as check } from "../primitives/position-transition-support.js";

export function initialShakeTask(task: SimulationTaskEntity, parent_node_id: string | undefined, now_ms: number): SimulationTaskEntity {
  const value = task.value;
  if (!needsPositionActionStart(value)) return task;
  const action = value.plan.move_list[value.action_index];
  check(action?.action === ActionType.Shake && value.progress === null);
  const { node_id, started_at } = positionActionStart(value, parent_node_id, now_ms);
  const progress: ActiveShakeProgress = { schema_version: 1, action: ActionType.Shake,
    action_id: value.action_ids[value.action_index]!, action_index: value.action_index, node_id, node_index: 0,
    completed: false, stage: ShakeStage.Inspect, pending_unit_id: null, cycle_index: 0, cycle_count: action.cycles,
    deadline_at: null, origin_steps: null, dependency_versions: { device_state_version: null, resource_versions: {},
      platform_version: null, valve_version: null, liquid_path_version: null, sources: [] } };
  return immutableCopy({ ...task, value: { ...value, status: TaskStatus.Running, started_at, progress } });
}
