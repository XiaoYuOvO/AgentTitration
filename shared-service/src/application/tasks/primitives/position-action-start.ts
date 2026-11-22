import { Uuid } from "../../../../../contracts/src/common.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { requireInspectionStart } from "../core/task-inspection-state.js";
import { requirePosition, WaterPositionErrorCode } from "./position-transition-support.js";

const validId = createValidator(Uuid);

export function needsPositionActionStart(value: SimulationTaskEntity["value"]): boolean {
  return value.status === TaskStatus.Accepted || (value.status === TaskStatus.Running && value.progress === null);
}

export function positionActionStart(value: SimulationTaskEntity["value"], parent_node_id: string | undefined, now_ms: number) {
  requireInspectionStart(value, requirePosition);
  const node = validId(parent_node_id);
  requirePosition(node.valid, WaterPositionErrorCode.InvalidIdentity);
  const date = new Date(now_ms);
  requirePosition(Number.isSafeInteger(now_ms) && Number.isFinite(date.getTime()));
  return { node_id: node.value, started_at: value.started_at ?? date.toISOString() };
}
