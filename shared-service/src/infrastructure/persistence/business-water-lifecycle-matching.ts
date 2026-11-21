import { EntityKind } from "../../../../contracts/src/common.js";
import { WaterLifecycleOperation } from "../../../../contracts/src/water-lifecycle-commit.js";
import type { WaterLifecycleDraft } from "../../../../contracts/src/water-lifecycle-commit.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { WaterBatchDecisionKind } from "../../application/tasks/transfer/water-lifecycle-types.js";
import { prepareWaterBatchCommit, prepareWaterIntakeCommit, completeWaterTaskCommit } from "../../application/tasks/transfer/water-lifecycle-draft.js";
import { sameValue } from "../../domain/collections.js";
import type { PositionAnchor } from "./business-position-anchor.js";

type State = Readonly<{ entities: ReadonlyMap<string, SimulationBusinessEntity>; anchors: ReadonlyMap<string, PositionAnchor> }>;
function current(state: State, draft: WaterLifecycleDraft) {
  const task = state.entities.get(`task/${draft.changes[0].entity_id}`), device = state.entities.get(`device/${draft.payload.device_id}`);
  return task?.entity_kind === EntityKind.Task && device?.entity_kind === EntityKind.Device && device.version === draft.payload.expected_device_version
    ? { task, device, now_ms: draft.payload.now_ms } : null;
}
abstract class LifecycleMatcher { abstract matches(state: State, draft: WaterLifecycleDraft): boolean; }
class PrepareMatcher extends LifecycleMatcher {
  override matches(state: State, draft: WaterLifecycleDraft): boolean {
    if (draft.payload.operation !== WaterLifecycleOperation.Prepare) return false;
    const input = current(state, draft); if (!input) return false;
    const expected = prepareWaterBatchCommit(input, { commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, correlation: draft.correlation,
      parent_node_id: draft.payload.parent_node_id, transfer_node_id: draft.payload.transfer_node_id });
    return expected.kind === WaterBatchDecisionKind.Prepared && sameValue(expected.draft, draft);
  }
}
class PrepareIntakeMatcher extends LifecycleMatcher {
  override matches(state: State, draft: WaterLifecycleDraft): boolean {
    if (draft.payload.operation !== WaterLifecycleOperation.PrepareIntake) return false;
    const input = current(state, draft), inventory = state.entities.get(`inventory/${draft.payload.inventory_id}`);
    if (!input || inventory?.entity_kind !== EntityKind.Inventory || inventory.version !== draft.payload.expected_inventory_version) return false;
    const inventories = [...state.entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
    const expected = prepareWaterIntakeCommit({ ...input, inventories }, { commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, correlation: draft.correlation,
      parent_node_id: draft.payload.parent_node_id, transfer_node_id: draft.payload.transfer_node_id });
    return sameValue(expected, draft);
  }
}
class CompleteMatcher extends LifecycleMatcher {
  override matches(state: State, draft: WaterLifecycleDraft): boolean {
    if (draft.payload.operation !== WaterLifecycleOperation.Complete) return false;
    const input = current(state, draft); if (!input) return false;
    const anchor = state.anchors.get(input.task.entity_id);
    if (!anchor || anchor.operation_id !== draft.payload.position_operation_id || anchor.commit_id !== draft.payload.position_commit_id
      || !sameValue(anchor.task, input.task) || !sameValue(anchor.device, input.device)) return false;
    const expected = completeWaterTaskCommit(input, { commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, correlation: draft.correlation,
      completion_event_id: draft.payload.completion_event_id, position_operation_id: draft.payload.position_operation_id, position_commit_id: draft.payload.position_commit_id });
    return sameValue(expected, draft);
  }
}
const matchers: Readonly<Record<WaterLifecycleOperation, LifecycleMatcher>> = Object.freeze({
  [WaterLifecycleOperation.Prepare]: new PrepareMatcher(), [WaterLifecycleOperation.PrepareIntake]: new PrepareIntakeMatcher(),
  [WaterLifecycleOperation.Complete]: new CompleteMatcher(),
});
export function waterLifecycleMatches(state: State, draft: WaterLifecycleDraft): boolean {
  try { return matchers[draft.payload.operation].matches(state, draft); } catch { return false; }
}
