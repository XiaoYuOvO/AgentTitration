import { EntityKind } from "../../../../contracts/src/common.js";
import { DropwiseLifecycleOperation } from "../../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DropwiseLifecycleDraft, DropwiseInspectionDraft } from "../../../../contracts/src/dropwise-lifecycle-commit.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { prepareDropwiseIntakeCommit, prepareDropwiseTargetCommit, prepareDropwiseBatchFinishCommit, prepareDropwiseNextPortionCommit } from "../../application/tasks/transfer/dropwise-lifecycle-draft.js";
import { sameValue } from "../../domain/collections.js";
import { completeDropwiseTaskCommit } from "../../application/tasks/transfer/dropwise-completion.js";
import { dropwiseInspectionMatches } from "./business-dropwise-inspection-matching.js";
import { prepareDropwisePostCleanCycleCommit } from "../../application/tasks/cleaning/dropwise-post-clean-cycle.js";

type Entities = ReadonlyMap<string, SimulationBusinessEntity>;
function isInspection(draft: DropwiseLifecycleDraft): draft is DropwiseInspectionDraft { return draft.payload.operation === DropwiseLifecycleOperation.Inspect; }
abstract class DropwiseLifecycleMatcher { abstract matches(entities: Entities, draft: DropwiseLifecycleDraft): boolean; }
class InspectMatcher extends DropwiseLifecycleMatcher {
  override matches(entities: Entities, draft: DropwiseLifecycleDraft): boolean {
    return isInspection(draft) && dropwiseInspectionMatches(entities, draft);
  }
}
class PrepareIntakeMatcher extends DropwiseLifecycleMatcher {
  override matches(entities: Entities, draft: DropwiseLifecycleDraft): boolean {
    if (draft.payload.operation !== DropwiseLifecycleOperation.PrepareIntake) return false;
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`), inventory = entities.get(`inventory/${draft.payload.inventory_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || inventory?.entity_kind !== EntityKind.Inventory
      || device.version !== draft.payload.expected_device_version || inventory.version !== draft.payload.expected_inventory_version) return false;
    const inventories = [...entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
    const expected = prepareDropwiseIntakeCommit({ task, device, inventories, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id, transfer_node_id: draft.payload.transfer_node_id });
    return sameValue(expected, draft);
  }
}
class PrepareTargetMatcher extends DropwiseLifecycleMatcher {
  override matches(entities: Entities, draft: DropwiseLifecycleDraft): boolean {
    if (draft.payload.operation !== DropwiseLifecycleOperation.PrepareTarget) return false;
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
    const expected = prepareDropwiseTargetCommit({ task, device, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id, transfer_node_id: draft.payload.transfer_node_id });
    return sameValue(expected, draft);
  }
}
class FinishBatchMatcher extends DropwiseLifecycleMatcher {
  override matches(entities: Entities, draft: DropwiseLifecycleDraft): boolean {
    if (draft.payload.operation !== DropwiseLifecycleOperation.FinishBatch) return false;
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
    const expected = prepareDropwiseBatchFinishCommit({ task, device, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id,
      transfer_node_id: draft.payload.transfer_node_id, clean_node_id: draft.payload.clean_node_id });
    return sameValue(expected, draft);
  }
}
class PrepareNextPortionMatcher extends DropwiseLifecycleMatcher {
  override matches(entities: Entities, draft: DropwiseLifecycleDraft): boolean {
    if (draft.payload.operation !== DropwiseLifecycleOperation.PrepareNextPortion) return false;
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
    const expected = prepareDropwiseNextPortionCommit({ task, device, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id });
    return sameValue(expected, draft);
  }
}
class ContinuePostCleanMatcher extends DropwiseLifecycleMatcher {
  override matches(entities: Entities, draft: DropwiseLifecycleDraft): boolean {
    if (draft.payload.operation !== DropwiseLifecycleOperation.ContinuePostClean) return false;
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`), inventory = entities.get(`inventory/${draft.payload.inventory_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || inventory?.entity_kind !== EntityKind.Inventory
      || device.version !== draft.payload.expected_device_version || inventory.version !== draft.payload.expected_inventory_version) return false;
    const inventories = [...entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
    const expected = prepareDropwisePostCleanCycleCommit({ task, device, inventories, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id, clean_node_id: draft.payload.clean_node_id });
    return sameValue(expected, draft);
  }
}
class CompleteMatcher extends DropwiseLifecycleMatcher {
  override matches(entities: Entities, draft: DropwiseLifecycleDraft): boolean {
    if (draft.payload.operation !== DropwiseLifecycleOperation.Complete) return false;
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
    const expected = completeDropwiseTaskCommit({ task, device, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id,
      completion_event_id: draft.payload.completion_event_id });
    return sameValue(expected, draft);
  }
}
const matchers: Readonly<Record<DropwiseLifecycleOperation, DropwiseLifecycleMatcher>> = Object.freeze({
  [DropwiseLifecycleOperation.Inspect]: new InspectMatcher(), [DropwiseLifecycleOperation.PrepareIntake]: new PrepareIntakeMatcher(),
  [DropwiseLifecycleOperation.PrepareTarget]: new PrepareTargetMatcher(), [DropwiseLifecycleOperation.FinishBatch]: new FinishBatchMatcher(),
  [DropwiseLifecycleOperation.PrepareNextPortion]: new PrepareNextPortionMatcher(), [DropwiseLifecycleOperation.ContinuePostClean]: new ContinuePostCleanMatcher(),
  [DropwiseLifecycleOperation.Complete]: new CompleteMatcher(),
});
export function dropwiseLifecycleMatches(entities: Entities, draft: DropwiseLifecycleDraft): boolean {
  try { return matchers[draft.payload.operation].matches(entities, draft); } catch { return false; }
}
