import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { InventoryUnknownReason } from "../../../../contracts/src/inventory.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { nextRecoveryVersion } from "./recovery-types.js";

export function interruptedProgress(value: SimulationTaskEntity["value"]) {
  return value.progress?.action === ActionType.Titrate && value.progress.dose_epoch !== null ? { ...value.progress, dose_epoch: null } : value.progress;
}
export function needsInventoryRecovery(entity: SimulationInventoryEntity, operations: readonly string[]): boolean {
  return operations.length > 0 || BigInt(entity.value.reserved.numerator) !== 0n;
}
export function priorInventoryCandidate(value: SimulationInventoryEntity["value"]) {
  return value.knowledge === StateCertainty.Known ? { remaining: value.remaining, batch_id: value.batch_id,
    basis: value.basis, evidence_ids: value.evidence_ids, device_state_version: value.device_state_version } : value.candidate;
}
export function interruptTask(entity: SimulationTaskEntity, now_ms: number): SimulationTaskEntity {
  const value = entity.value, timestamp = new Date(Math.max(now_ms, Date.parse(value.updated_at))).toISOString();
  const progress = interruptedProgress(value);
  return { ...entity, version: nextRecoveryVersion(entity.version), value: { ...value,
    status: TaskStatus.Interrupted, task_version: nextRecoveryVersion(value.task_version), updated_at: timestamp, finished_at: timestamp,
    progress, pause: value.pause ? { ...value.pause, allowed_operations: [] } : null } };
}
export function recoverInventory(entity: SimulationInventoryEntity, operations: readonly string[], device_state_version: number,
  event_id: string): SimulationInventoryEntity | null {
  const value = entity.value;
  if (!needsInventoryRecovery(entity, operations)) return null;
  const candidate = priorInventoryCandidate(value);
  return { ...entity, version: nextRecoveryVersion(entity.version), value: { ...value, knowledge: StateCertainty.Unknown,
    remaining: null, basis: null, device_state_version, candidate, unresolved_effects: operations,
    evidence_ids: [...new Set([...value.evidence_ids, event_id])],
    unknown_reason: value.knowledge === StateCertainty.Known ? InventoryUnknownReason.RecoveryRequired : value.unknown_reason } };
}
