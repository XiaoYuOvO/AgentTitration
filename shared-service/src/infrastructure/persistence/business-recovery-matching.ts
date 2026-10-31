import { EntityKind } from "../../../../contracts/src/common.js";
import type { RecoveryCommit, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { prepareSimulationRecovery } from "../../application/recovery/prepare-recovery.js";
import { sameValue } from "../../domain/collections.js";

export function recoveryMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, draft: RecoveryCommit): boolean {
  const current = [...entities.values()], devices = current.filter(entity => entity.entity_kind === EntityKind.Device);
  if (devices.length !== 1) return false;
  try {
    const expected = prepareSimulationRecovery({ recovery_event_id: draft.payload.recovery_event_id, now_ms: draft.payload.now_ms,
      device: devices[0], tasks: current.filter(entity => entity.entity_kind === EntityKind.Task),
      inventories: current.filter(entity => entity.entity_kind === EntityKind.Inventory) });
    return expected.recovered_at === draft.payload.recovered_at && sameValue(expected.changes, draft.changes)
      && sameValue(expected.interrupted_task_ids, draft.payload.interrupted_task_ids)
      && sameValue(expected.unresolved_operation_ids, draft.payload.unresolved_operation_ids);
  } catch { return false; }
}
