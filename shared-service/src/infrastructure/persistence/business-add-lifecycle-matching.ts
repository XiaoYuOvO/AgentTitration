import { EntityKind } from "../../../../contracts/src/common.js";
import { AddLifecycleOperation } from "../../../../contracts/src/add-lifecycle-commit.js";
import type { AddLifecycleDraft } from "../../../../contracts/src/add-lifecycle-commit.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { prepareAddIntakeCommit, prepareAddTargetCommit, prepareAddBatchFinishCommit } from "../../application/tasks/transfer/add-lifecycle-draft.js";
import { sameValue } from "../../domain/collections.js";
import { preparePostCleanCycleCommit } from "../../application/tasks/cleaning/post-clean-cycle.js";
import { preparePreCleanCycleCommit } from "../../application/tasks/cleaning/pre-clean-cycle.js";
import { completeAddTaskCommit } from "../../application/tasks/transfer/add-completion.js";
import { prepareAddInspectionCommit } from "../../application/tasks/transfer/add-inspection-commit.js";

type Entities = ReadonlyMap<string, SimulationBusinessEntity>;
abstract class AddLifecycleMatcher { abstract matches(entities: Entities, draft: AddLifecycleDraft): boolean; }
class InspectMatcher extends AddLifecycleMatcher {
  override matches(entities: Entities, draft: AddLifecycleDraft): boolean {
    if (draft.payload.operation !== AddLifecycleOperation.Inspect) return false;
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
    const expected = prepareAddInspectionCommit({ task, device, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id,
      clean_node_id: draft.payload.clean_node_id, pause_id: draft.payload.pause_id });
    return sameValue(expected, draft);
  }
}
class PrepareIntakeMatcher extends AddLifecycleMatcher {
  override matches(entities: Entities, draft: AddLifecycleDraft): boolean {
    if (draft.payload.operation !== AddLifecycleOperation.PrepareIntake) return false;
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`), inventory = entities.get(`inventory/${draft.payload.inventory_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || inventory?.entity_kind !== EntityKind.Inventory
      || device.version !== draft.payload.expected_device_version || inventory.version !== draft.payload.expected_inventory_version) return false;
    const inventories = [...entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
    const expected = prepareAddIntakeCommit({ task, device, inventories, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id, transfer_node_id: draft.payload.transfer_node_id });
    return sameValue(expected, draft);
  }
}
class PrepareTargetMatcher extends AddLifecycleMatcher {
  override matches(entities: Entities, draft: AddLifecycleDraft): boolean {
    if (draft.payload.operation !== AddLifecycleOperation.PrepareTarget) return false;
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
    const expected = prepareAddTargetCommit({ task, device, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id, transfer_node_id: draft.payload.transfer_node_id });
    return sameValue(expected, draft);
  }
}
class FinishBatchMatcher extends AddLifecycleMatcher {
  override matches(entities: Entities, draft: AddLifecycleDraft): boolean {
    if (draft.payload.operation !== AddLifecycleOperation.FinishBatch) return false;
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
    const expected = prepareAddBatchFinishCommit({ task, device, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id,
      transfer_node_id: draft.payload.transfer_node_id, clean_node_id: draft.payload.clean_node_id });
    return sameValue(expected, draft);
  }
}
class ContinuePostCleanMatcher extends AddLifecycleMatcher {
  override matches(entities: Entities, draft: AddLifecycleDraft): boolean {
    if (draft.payload.operation !== AddLifecycleOperation.ContinuePostClean) return false;
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`), inventory = entities.get(`inventory/${draft.payload.inventory_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || inventory?.entity_kind !== EntityKind.Inventory
      || device.version !== draft.payload.expected_device_version || inventory.version !== draft.payload.expected_inventory_version) return false;
    const inventories = [...entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
    const expected = preparePostCleanCycleCommit({ task, device, inventories, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id, clean_node_id: draft.payload.clean_node_id });
    return sameValue(expected, draft);
  }
}
class ContinuePreCleanMatcher extends AddLifecycleMatcher {
  override matches(entities: Entities, draft: AddLifecycleDraft): boolean {
    if (draft.payload.operation !== AddLifecycleOperation.ContinuePreClean) return false;
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`), inventory = entities.get(`inventory/${draft.payload.inventory_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || inventory?.entity_kind !== EntityKind.Inventory
      || device.version !== draft.payload.expected_device_version || inventory.version !== draft.payload.expected_inventory_version) return false;
    const inventories = [...entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
    const expected = preparePreCleanCycleCommit({ task, device, inventories, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id, clean_node_id: draft.payload.clean_node_id });
    return sameValue(expected, draft);
  }
}
class CompleteMatcher extends AddLifecycleMatcher {
  override matches(entities: Entities, draft: AddLifecycleDraft): boolean {
    if (draft.payload.operation !== AddLifecycleOperation.Complete) return false;
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
    const expected = completeAddTaskCommit({ task, device, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id, operation_id: draft.correlation.operation_id,
      correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id, completion_event_id: draft.payload.completion_event_id });
    return sameValue(expected, draft);
  }
}
const matchers: Readonly<Record<AddLifecycleOperation, AddLifecycleMatcher>> = Object.freeze({
  [AddLifecycleOperation.Inspect]: new InspectMatcher(),
  [AddLifecycleOperation.PrepareIntake]: new PrepareIntakeMatcher(), [AddLifecycleOperation.PrepareTarget]: new PrepareTargetMatcher(),
  [AddLifecycleOperation.FinishBatch]: new FinishBatchMatcher(), [AddLifecycleOperation.ContinuePostClean]: new ContinuePostCleanMatcher(),
  [AddLifecycleOperation.Complete]: new CompleteMatcher(), [AddLifecycleOperation.ContinuePreClean]: new ContinuePreCleanMatcher(),
});
export function addLifecycleMatches(entities: Entities, draft: AddLifecycleDraft): boolean {
  try { return matchers[draft.payload.operation].matches(entities, draft); } catch { return false; }
}
