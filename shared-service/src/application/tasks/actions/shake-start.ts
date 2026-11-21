import { ShakeStage } from "../../../../../contracts/src/action-progress.js";
import type { ShakeProgress } from "../../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { requirePosition as check, WaterPositionErrorCode } from "../primitives/position-transition-support.js";

const validId = createValidator(Uuid);
export function initialShakeTask(task: SimulationTaskEntity, parent_node_id: string | undefined, now_ms: number): SimulationTaskEntity {
  const value = task.value;
  if (value.status !== TaskStatus.Accepted && !(value.status === TaskStatus.Running && value.progress === null)) return task;
  const action = value.plan.move_list[value.action_index], node = validId(parent_node_id);
  check(action?.action === ActionType.Shake && value.progress === null);
  check(value.pause === null && !value.cancel_intent && value.inflight_unit === null && (value.status === TaskStatus.Accepted ? value.action_index === 0 && value.started_at === null : value.started_at !== null) && value.finished_at === null);
  check(node.valid, WaterPositionErrorCode.InvalidIdentity);
  const date = new Date(now_ms); check(Number.isSafeInteger(now_ms) && Number.isFinite(date.getTime()));
  const progress: Extract<ShakeProgress, { completed: false }> = { schema_version: 1, action: ActionType.Shake,
    action_id: value.action_ids[value.action_index]!, action_index: value.action_index, node_id: node.value, node_index: 0,
    completed: false, stage: ShakeStage.Inspect, pending_unit_id: null, cycle_index: 0, cycle_count: action.cycles,
    deadline_at: null, origin_steps: null, dependency_versions: { device_state_version: null, resource_versions: {},
      platform_version: null, valve_version: null, liquid_path_version: null, sources: [] } };
  return immutableCopy({ ...task, value: { ...value, status: TaskStatus.Running, started_at: value.started_at ?? date.toISOString(), progress } });
}
