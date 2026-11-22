import { EntityKind } from "../../../../contracts/src/common.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { TitrationSegmentError, TitrationSegmentErrorCode } from "../../application/tasks/titration/titration-segment-context.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { sameValue } from "../../domain/collections.js";

type TaskValue = SimulationTaskEntity["value"];
type Progress = Extract<TaskValue["progress"], { action: ActionType.Titrate }>;

export function matchesTitrationStep(task: SimulationTaskEntity, replacement: SimulationTaskEntity,
  now_ms: number, progressFields: Partial<Progress>, status = task.value.status, pause = task.value.pause): boolean {
  const prior = task.value, next = replacement.value;
  if (prior.progress?.action !== ActionType.Titrate || now_ms < Date.parse(prior.updated_at) || now_ms !== Date.parse(next.updated_at)) return false;
  return sameValue(next.progress, { ...prior.progress, ...progressFields, node_index: prior.progress.node_index + 1 })
    && sameValue(next, { ...prior, status, pause, progress: next.progress, progress_seq: prior.progress_seq + 1,
      task_version: prior.task_version + 1, updated_at: next.updated_at });
}

export function matchesSingleEvidence(events: readonly string[], keys: readonly string[], event: string, key: string): boolean {
  return sameValue(events, [event]) && sameValue(keys, [key]);
}

export function matchesPause(task: SimulationTaskEntity, replacement: SimulationTaskEntity, now_ms: number, progress: TaskValue["progress"], pause: TaskValue["pause"]): boolean {
  const value = task.value;
  return now_ms >= Date.parse(value.updated_at) && sameValue(replacement.value, { ...value, status: TaskStatus.Paused, pause, progress,
    task_version: value.task_version + 1, progress_seq: value.progress_seq + 1, updated_at: new Date(now_ms).toISOString() });
}

export function titrationEntity<K extends EntityKind>(entities: ReadonlyMap<string, SimulationBusinessEntity>, kind: K, id: string): Extract<SimulationBusinessEntity, { entity_kind: K }> {
  const entity = entities.get(`${kind}/${id}`);
  if (entity?.entity_kind !== kind) throw new TitrationSegmentError(TitrationSegmentErrorCode.InvalidState);
  return entity as Extract<SimulationBusinessEntity, { entity_kind: K }>;
}
