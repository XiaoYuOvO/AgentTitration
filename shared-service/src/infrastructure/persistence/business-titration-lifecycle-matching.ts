import { EntityKind } from "../../../../contracts/src/common.js";
import { TitrationLifecycleOperation } from "../../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationLifecycleCommit } from "../../../../contracts/src/titration-lifecycle-commit.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { prepareTitrationIntakeCommit } from "../../application/tasks/titration-intake-commit.js";
import { prepareTitrationTargetCommit } from "../../application/tasks/titration-target-commit.js";
import { sameValue } from "../../domain/collections.js";
import { titrationInspectionMatches } from "./business-titration-inspection-matching.js";

type Entities = ReadonlyMap<string, SimulationBusinessEntity>;
type CommitMap = { [O in TitrationLifecycleOperation]: Extract<TitrationLifecycleCommit, { payload: { operation: O } }> };
abstract class TitrationLifecycleMatcher<O extends TitrationLifecycleOperation> { abstract matches(entities: Entities, draft: CommitMap[O]): boolean; }
class InspectMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.Inspect> {
  override matches(entities: Entities, draft: CommitMap[TitrationLifecycleOperation.Inspect]): boolean { return titrationInspectionMatches(entities, draft); }
}
class IntakeMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.PrepareIntake> {
  override matches(entities: Entities, draft: CommitMap[TitrationLifecycleOperation.PrepareIntake]): boolean {
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`), inventory = entities.get(`inventory/${draft.payload.inventory_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || inventory?.entity_kind !== EntityKind.Inventory
      || device.version !== draft.payload.expected_device_version || inventory.version !== draft.payload.expected_inventory_version) return false;
    const inventories = [...entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
    const expected = prepareTitrationIntakeCommit({ task, device, inventories, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id, transfer_node_id: draft.payload.transfer_node_id });
    return sameValue(expected, draft);
  }
}
class TargetMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.PrepareTarget> {
  override matches(entities: Entities, draft: CommitMap[TitrationLifecycleOperation.PrepareTarget]): boolean {
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
    const expected = prepareTitrationTargetCommit({ task, device, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id, transfer_node_id: draft.payload.transfer_node_id });
    return sameValue(expected, draft);
  }
}
const matchers: { readonly [O in TitrationLifecycleOperation]: TitrationLifecycleMatcher<O> } = Object.freeze({
  [TitrationLifecycleOperation.Inspect]: new InspectMatcher(), [TitrationLifecycleOperation.PrepareIntake]: new IntakeMatcher(), [TitrationLifecycleOperation.PrepareTarget]: new TargetMatcher(),
});
function matches<O extends TitrationLifecycleOperation>(operation: O, entities: Entities, draft: CommitMap[O]): boolean { return matchers[operation].matches(entities, draft); }
export function titrationLifecycleMatches(entities: Entities, draft: TitrationLifecycleCommit): boolean {
  try { return matches(draft.payload.operation, entities, draft); } catch { return false; }
}
