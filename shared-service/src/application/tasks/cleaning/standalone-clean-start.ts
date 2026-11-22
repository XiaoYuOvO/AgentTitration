import { needsPositionActionStart, positionActionStart } from "../primitives/position-action-start.js";
import type { CleanActionProgress } from "../../../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { immutableCopy } from "../../../domain/collections.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { requirePosition as check } from "../primitives/position-transition-support.js";

export function initialStandaloneCleanTask(task: SimulationTaskEntity, device: SimulationDeviceEntity, parent_node_id: string | undefined, now_ms: number): SimulationTaskEntity {
  const value = task.value;
  if (!needsPositionActionStart(value)) return task;
  const action = value.plan.move_list[value.action_index];
  check(action?.action === ActionType.Clean && value.progress === null);
  const { node_id, started_at } = positionActionStart(value, parent_node_id, now_ms);
  const progress: Extract<CleanActionProgress, { completed: false }> = { schema_version: 1, action: ActionType.Clean,
    action_id: value.action_ids[value.action_index]!, action_index: value.action_index, node_id, node_index: 0,
    completed: false, stage: CleanStage.Inspect, strategy: CleanStrategy.Standalone, pending_unit_id: null,
    cycle_index: 0, cycle_count: action.cycles, waste_id: value.snapshot.actions.standalone_clean.waste_id, deadline_at: null,
    dependency_versions: intakeDependencyVersions(device, []) };
  return immutableCopy({ ...task, value: { ...value, status: TaskStatus.Running, started_at, progress } });
}
