import { EntityKind } from "../../../../contracts/src/common.js";
import { TitrationLifecycleOperation } from "../../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationLifecycleCommit } from "../../../../contracts/src/titration-lifecycle-commit.js";
import { prepareTitrationIntakeCommit } from "../../application/tasks/titration-intake-commit.js";
import { prepareTitrationTargetCommit } from "../../application/tasks/titration-target-commit.js";
import { sameValue } from "../../domain/collections.js";
import { titrationInspectionMatches } from "./business-titration-inspection-matching.js";
import type { TitrationRefillLedger, TitrationRefillState } from "./titration-refill-ledger.js";

type State = TitrationRefillState & Readonly<{ refills: TitrationRefillLedger }>;
type CommitMap = { [O in TitrationLifecycleOperation]: Extract<TitrationLifecycleCommit, { payload: { operation: O } }> };
abstract class TitrationLifecycleMatcher<O extends TitrationLifecycleOperation> { abstract matches(state: State, draft: CommitMap[O]): boolean; }
class InspectMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.Inspect> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.Inspect]): boolean { return titrationInspectionMatches(state.entities, draft); }
}
class IntakeMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.PrepareIntake> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.PrepareIntake]): boolean {
    const entities = state.entities, task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`), inventory = entities.get(`inventory/${draft.payload.inventory_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || inventory?.entity_kind !== EntityKind.Inventory
      || device.version !== draft.payload.expected_device_version || inventory.version !== draft.payload.expected_inventory_version) return false;
    const inventories = [...entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
    const expected = prepareTitrationIntakeCommit({ task, device, inventories, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id, transfer_node_id: draft.payload.transfer_node_id });
    return sameValue(expected, draft);
  }
}
class TargetMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.PrepareTarget> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.PrepareTarget]): boolean {
    const entities = state.entities, task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
    const expected = prepareTitrationTargetCommit({ task, device, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id, transfer_node_id: draft.payload.transfer_node_id });
    return sameValue(expected, draft);
  }
}
class RefillMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.PrepareRefill> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.PrepareRefill]): boolean { return state.refills.matches(state, draft); }
}
const matchers: { readonly [O in TitrationLifecycleOperation]: TitrationLifecycleMatcher<O> } = Object.freeze({
  [TitrationLifecycleOperation.Inspect]: new InspectMatcher(), [TitrationLifecycleOperation.PrepareIntake]: new IntakeMatcher(), [TitrationLifecycleOperation.PrepareTarget]: new TargetMatcher(), [TitrationLifecycleOperation.PrepareRefill]: new RefillMatcher(),
});
function matches<O extends TitrationLifecycleOperation>(operation: O, state: State, draft: CommitMap[O]): boolean { return matchers[operation].matches(state, draft); }
export function titrationLifecycleMatches(state: State, draft: TitrationLifecycleCommit): boolean {
  try { return matches(draft.payload.operation, state, draft); } catch { return false; }
}
