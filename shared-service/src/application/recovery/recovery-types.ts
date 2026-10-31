import type { SimulationEntityChange } from "../../../../contracts/src/simulation-commit.js";

export enum RecoveryPreparationCode {
  InvalidInput = "invalid_input", IdentityConflict = "identity_conflict", MissingSource = "missing_source", ResourceExhausted = "resource_exhausted",
}
export class RecoveryPreparationError extends Error {
  constructor(readonly code: RecoveryPreparationCode, message: string) { super(message); this.name = "RecoveryPreparationError"; }
}
export type RecoveryCandidate = Readonly<{ recovery_event_id: string; recovered_at: string;
  changes: readonly SimulationEntityChange[]; interrupted_task_ids: readonly string[]; unresolved_operation_ids: readonly string[] }>;
export function nextRecoveryVersion(version: number): number {
  if (version === Number.MAX_SAFE_INTEGER) throw new RecoveryPreparationError(RecoveryPreparationCode.ResourceExhausted, "Recovery entity version is exhausted.");
  return version + 1;
}
