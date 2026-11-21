import { TitrationInspectionError } from "../../application/actions/titration-inspection-context.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import type { TitrationInspectionDraft } from "../../../../contracts/src/titration-lifecycle-commit.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { prepareTitrationInspectionCommit } from "../../application/tasks/titration/titration-inspection-commit.js";
import { sameValue } from "../../domain/collections.js";

export function titrationInspectionMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, draft: TitrationInspectionDraft): boolean {
  const task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
  if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
  try {
    const expected = prepareTitrationInspectionCommit({ task, device, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id,
      vision_session_id: draft.payload.vision_session_id, pause_id: draft.payload.pause_id });
    return sameValue(expected, draft);
  } catch (error) {
    if (error instanceof TitrationInspectionError) return false;
    throw error;
  }
}
