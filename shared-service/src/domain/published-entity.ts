import { EntityKind } from "../../../contracts/src/common.js";
import type { SimulationBusinessEntity } from "../../../contracts/src/simulation-commit.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import { sameValue } from "./collections.js";

const published = new WeakSet<object>();

export function publishedEntity<T extends SimulationBusinessEntity | null>(entity: T): T {
  if (entity !== null && Object.isFrozen(entity)) published.add(entity);
  return entity;
}

function sameTaskIdentity({ value }: SimulationTaskEntity, expected: SimulationTaskEntity): boolean {
  const prior = expected.value, unit = value.inflight_unit, reserved = prior.inflight_unit;
  if (unit && reserved && "operation_id" in unit && "operation_id" in reserved && unit.operation_id !== reserved.operation_id) return false;
  return value.task_version === prior.task_version && value.status === prior.status && value.progress_seq === prior.progress_seq
    && value.action_index === prior.action_index && value.plan_revision === prior.plan_revision && value.cancel_intent === prior.cancel_intent
    && value.pause?.pause_id === prior.pause?.pause_id && unit?.kind === reserved?.kind && unit?.unit_id === reserved?.unit_id;
}

export function matchesPublishedEntity(current: SimulationBusinessEntity | null, expected: SimulationBusinessEntity): boolean {
  if (current === null) return false;
  if (!published.has(current)) return sameValue(current, expected);
  if (current.entity_kind !== expected.entity_kind || current.entity_id !== expected.entity_id || current.version !== expected.version) return false;
  return current.entity_kind !== EntityKind.Task || (expected.entity_kind === EntityKind.Task && sameTaskIdentity(current, expected));
}
