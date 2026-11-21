import { StartupInspectionError } from "../../application/actions/startup-inspection-context.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import type { StartupInspectionDraft } from "../../../../contracts/src/startup-lifecycle-commit.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { prepareStartupInspectionCommit } from "../../application/tasks/actions/startup-inspection-commit.js";
import { sameValue } from "../../domain/collections.js";

export function startupInspectionMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, draft: StartupInspectionDraft): boolean {
  try {
    const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
    const expected = prepareStartupInspectionCommit({ task, device, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, parent_node_id: draft.payload.parent_node_id, pause_id: draft.payload.pause_id, correlation: draft.correlation }, draft.payload.preparation_version === undefined);
    return sameValue(expected, draft);
  } catch (error) {
    if (error instanceof StartupInspectionError) return false;
    throw error;
  }
}
