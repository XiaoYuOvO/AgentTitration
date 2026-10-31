import type { RecoveryInput } from "../../../contracts/src/recovery-input.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { RecoveryOperation } from "../../../contracts/src/simulation-commit.js";
import type { RecoveryCommit } from "../../../contracts/src/simulation-commit.js";
import { prepareSimulationRecovery } from "../../src/application/recovery/prepare-recovery.js";
import type { RecoveryCandidate } from "../../src/application/recovery/recovery-types.js";
import type { JournalBoundary } from "../../src/infrastructure/persistence/journal-codec.js";

export function recoveryCommitFixture(input: RecoveryInput, previous: JournalBoundary, commit_id: string, operation_id: string): Readonly<{
  candidate: RecoveryCandidate; draft: RecoveryCommit;
}> {
  const candidate = prepareSimulationRecovery(input);
  return { candidate, draft: { event_type: JournalEventType.RecoveryCommitted, correlation: { operation_id }, commit_id,
    input_event_ids: [], settlement_keys: [], changes: candidate.changes,
    payload: { operation: RecoveryOperation.Recover, mock: true, recovery_event_id: candidate.recovery_event_id,
      now_ms: input.now_ms, recovered_at: candidate.recovered_at, previous_boundary: { record_seq: previous.record_seq, record_hash: previous.record_hash },
      interrupted_task_ids: candidate.interrupted_task_ids, unresolved_operation_ids: candidate.unresolved_operation_ids } } };
}
