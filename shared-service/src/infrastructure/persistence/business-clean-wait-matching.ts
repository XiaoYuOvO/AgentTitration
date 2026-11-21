import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { SimulationEffectOperation } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity, SimulationCleanWaitDraft } from "../../../../contracts/src/simulation-commit.js";
import { CleanWaitDecisionKind } from "../../application/tasks/cleaning/clean-wait.js";
import { prepareCleanWaitCommit } from "../../application/tasks/cleaning/clean-wait-factory.js";
import { sameValue } from "../../domain/collections.js";

export function isCleanWait(draft: SimulationBusinessDraft): draft is SimulationCleanWaitDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.CleanWait;
}
export function cleanWaitMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, draft: SimulationCleanWaitDraft): boolean {
  const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`), inventory = entities.get(`inventory/${draft.payload.inventory_id}`);
  if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || inventory?.entity_kind !== EntityKind.Inventory) return false;
  if (device.version !== draft.payload.expected_device_version || inventory.version !== draft.payload.expected_inventory_version) return false;
  if ([...entities.values()].some(entity => entity.entity_kind === EntityKind.Task && entity.value.inflight_unit !== null)) return false;
  try {
    const inventories = [...entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
    const decision = prepareCleanWaitCommit({ task, device, inventories, now_ms: draft.payload.now_ms }, draft.commit_id, draft.correlation);
    return decision.kind === CleanWaitDecisionKind.Advance && sameValue(draft, decision.draft);
  } catch { return false; }
}
