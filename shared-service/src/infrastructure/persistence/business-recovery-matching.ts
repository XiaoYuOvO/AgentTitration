import { RecoveryPreparationCode, RecoveryPreparationError } from "../../application/recovery/recovery-types.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { RecoveryOperation } from "../../../../contracts/src/simulation-commit.js";
import type { RecoveryDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { JournalBoundary } from "./journal-codec.js";
import { prepareSimulationRecovery } from "../../application/recovery/prepare-recovery.js";
import { sameValue } from "../../domain/collections.js";

export type RecoveryCommitRequest = Readonly<{ recovery_event_id: string; commit_id: string; operation_id: string; now_ms: number }>;
function recoveryCandidate(entities: ReadonlyMap<string, SimulationBusinessEntity>, recovery_event_id: string, now_ms: number) {
  const current = [...entities.values()], devices = current.filter(entity => entity.entity_kind === EntityKind.Device);
  if (devices.length !== 1) throw new RecoveryPreparationError(RecoveryPreparationCode.InvalidInput, "Recovery requires exactly one committed device.");
  return prepareSimulationRecovery({ recovery_event_id, now_ms, device: devices[0]!,
    tasks: current.filter(entity => entity.entity_kind === EntityKind.Task), inventories: current.filter(entity => entity.entity_kind === EntityKind.Inventory) });
}
export function createRecoveryCommit(entities: ReadonlyMap<string, SimulationBusinessEntity>, input: RecoveryCommitRequest, previous: JournalBoundary): RecoveryDraft {
  const candidate = recoveryCandidate(entities, input.recovery_event_id, input.now_ms);
  return { event_type: JournalEventType.RecoveryCommitted, correlation: { operation_id: input.operation_id }, commit_id: input.commit_id,
    input_event_ids: [], settlement_keys: [], changes: candidate.changes,
    payload: { operation: RecoveryOperation.Recover, mock: true, recovery_event_id: candidate.recovery_event_id,
      now_ms: input.now_ms, recovered_at: candidate.recovered_at, previous_boundary: { record_seq: previous.record_seq, record_hash: previous.record_hash },
      interrupted_task_ids: candidate.interrupted_task_ids, unresolved_operation_ids: candidate.unresolved_operation_ids } };
}
export function recoveryMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, draft: RecoveryDraft): boolean {
  try {
    const expected = recoveryCandidate(entities, draft.payload.recovery_event_id, draft.payload.now_ms);
    return expected.recovered_at === draft.payload.recovered_at && sameValue(expected.changes, draft.changes)
      && sameValue(expected.interrupted_task_ids, draft.payload.interrupted_task_ids)
      && sameValue(expected.unresolved_operation_ids, draft.payload.unresolved_operation_ids);
  } catch (error) {
    if (error instanceof RecoveryPreparationError) return false;
    throw error;
  }
}
