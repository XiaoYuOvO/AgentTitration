import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { SimulationEffectOperation } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity, SimulationPositionAdvanceDraft } from "../../../../contracts/src/simulation-commit.js";
import { preparePositionAdvance } from "../../application/tasks/primitives/position-reservation.js";
import { sameValue } from "../../domain/collections.js";

export function isPositionAdvance(draft: SimulationBusinessDraft): draft is SimulationPositionAdvanceDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.PositionAdvance;
}
export function positionAdvanceMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, draft: SimulationPositionAdvanceDraft): boolean {
  const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
  if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
  if ([...entities.values()].some(entity => entity.entity_kind === EntityKind.Task && entity.value.inflight_unit !== null)) return false;
  const progress = draft.changes[0].replacement.value.progress; if (progress === null) return false;
  try { return sameValue(draft, preparePositionAdvance({ task, device, now_ms: draft.payload.now_ms, parent_node_id: progress.node_id }, draft.commit_id, draft.correlation)); }
  catch { return false; }
}
