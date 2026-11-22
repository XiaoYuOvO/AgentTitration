import { ClientPurpose } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { settledWaterBoundaryPause, waterControlUnit } from "../../application/tasks/transfer/water-intake-cancel.js";
import { TaskAllowedOperation, TaskStatus } from "../../../../contracts/src/task-state.js";
import { controlTask } from "./business-task-control-fields.js";
import { controlOutcome } from "./business-shake-control-matching.js";
import type { DurableFact } from "./business-commit-state.js";
import { hasTaskUnitRegistration } from "./business-uv-control-matching.js";

const waterBoundary = { action: ActionType.Water, unit: waterControlUnit, paused: settledWaterBoundaryPause };
export function waterControlMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, facts: ReadonlyMap<string, DurableFact>, draft: SimulationBusinessDraft): boolean {
  if (draft.event_type !== JournalEventType.TaskControlCommitted) return true;
  const task = controlTask(entities, draft, ActionType.Water);
  if (!task) return true;
  const { purpose } = draft.correlation;
  if (purpose !== ClientPurpose.Mcp && purpose !== ClientPurpose.Management) return false;
  if (!waterControlState(task, draft.payload.operation)) return false;
  if (waterControlUnit(task) !== null && !hasTaskUnitRegistration(facts, task)) return false;
  return controlOutcome(task, draft, waterBoundary);
}
function waterControlState(task: SimulationTaskEntity, kind: TaskCommitOperation) {
  const { started_at, finished_at, cancel_intent, status, pause } = task.value;
  if (started_at === null || finished_at !== null || cancel_intent || (status === TaskStatus.Running && pause !== null)) return false;
  return waterPauseAllows(pause, kind);
}
function waterPauseAllows(pause: SimulationTaskEntity["value"]["pause"], kind: TaskCommitOperation) {
  if (pause === null) return true;
  if (kind === TaskCommitOperation.Resume) return pause.allowed_operations.some(item => item === TaskAllowedOperation.Resume);
  if (kind === TaskCommitOperation.Cancel) return pause.allowed_operations.includes(TaskAllowedOperation.Cancel);
  return false;
}
