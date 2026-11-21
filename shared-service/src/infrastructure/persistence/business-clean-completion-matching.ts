import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { SimulationEffectOperation } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessDraft, SimulationBusinessEntity, SimulationCleanCompletionDraft } from "../../../../contracts/src/simulation-commit.js";
import { completeStandaloneCleanTaskCommit } from "../../application/tasks/cleaning/standalone-clean-completion.js";
import { sameValue } from "../../domain/collections.js";

export function isCleanCompletion(draft: SimulationBusinessDraft): draft is SimulationCleanCompletionDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.CleanComplete;
}
export function cleanCompletionMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, draft: SimulationCleanCompletionDraft): boolean {
  const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
  if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
  if ([...entities.values()].some(entity => entity.entity_kind === EntityKind.Task && entity.value.inflight_unit !== null)) return false;
  try {
    return sameValue(draft, completeStandaloneCleanTaskCommit({ task, device, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, completion_event_id: draft.payload.completion_event_id, correlation: draft.correlation }));
  } catch { return false; }
}
