import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { InventoryUnknownReason, type SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { RecoveryContext, sortRecoveryEntities } from "../../application/recovery/recovery-context.js";
import { interruptedProgress, needsInventoryRecovery, priorInventoryCandidate } from "../../application/recovery/entity-recovery.js";
import { recoveredDeviceMatches } from "./recovered-device-matching.js";
import { RecoveryPreparationCode, RecoveryPreparationError } from "../../application/recovery/recovery-types.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { RecoveryOperation } from "../../../../contracts/src/simulation-commit.js";
import type { RecoveryDraft, SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { JournalBoundary } from "./journal-codec.js";
import { prepareSimulationRecovery } from "../../application/recovery/prepare-recovery.js";
import { sameValue } from "../../domain/collections.js";

export type RecoveryCommitRequest = Readonly<{ recovery_event_id: string; commit_id: string; operation_id: string; now_ms: number }>;
function recoveryInput(entities: ReadonlyMap<string, SimulationBusinessEntity>, recovery_event_id: string, now_ms: number) {
  const current = [...entities.values()], devices = current.filter(entity => entity.entity_kind === EntityKind.Device);
  if (devices.length !== 1) throw new RecoveryPreparationError(RecoveryPreparationCode.InvalidInput, "Recovery requires exactly one committed device.");
  return { recovery_event_id, now_ms, device: devices[0]!,
    tasks: current.filter(entity => entity.entity_kind === EntityKind.Task), inventories: current.filter(entity => entity.entity_kind === EntityKind.Inventory) };
}
export function createRecoveryCommit(entities: ReadonlyMap<string, SimulationBusinessEntity>, input: RecoveryCommitRequest, previous: JournalBoundary): RecoveryDraft {
  const current = recoveryInput(entities, input.recovery_event_id, input.now_ms);
  const candidate = prepareSimulationRecovery(current);
  return { event_type: JournalEventType.RecoveryCommitted, correlation: { operation_id: input.operation_id }, commit_id: input.commit_id,
    input_event_ids: [], settlement_keys: [], changes: candidate.changes,
    payload: { operation: RecoveryOperation.Recover, mock: current.device.value.mock, recovery_event_id: candidate.recovery_event_id,
      now_ms: input.now_ms, recovered_at: candidate.recovered_at, previous_boundary: { record_seq: previous.record_seq, record_hash: previous.record_hash },
      interrupted_task_ids: candidate.interrupted_task_ids, unresolved_operation_ids: candidate.unresolved_operation_ids } };
}
function interruptionMatches(task: SimulationTaskEntity, replacement: SimulationTaskEntity, now_ms: number): boolean {
  const prior = task.value, value = replacement.value;
  const timestamp = new Date(Math.max(now_ms, Date.parse(prior.updated_at))).toISOString();
  return sameValue(value, { ...prior, status: TaskStatus.Interrupted, task_version: prior.task_version + 1, updated_at: timestamp, finished_at: timestamp,
    progress: interruptedProgress(prior), pause: prior.pause ? { ...prior.pause, allowed_operations: [] } : null });
}
function inventoryRecoveryMatches(inventory: SimulationInventoryEntity, replacement: SimulationInventoryEntity, operations: readonly string[], version: number, event: string): boolean {
  const prior = inventory.value, value = replacement.value;
  if (value.knowledge !== StateCertainty.Unknown || value.device_state_version !== version || !sameValue(value.unresolved_effects, operations)) return false;
  if (!sameValue(value.candidate, priorInventoryCandidate(prior)) || !sameValue(value.evidence_ids, [...new Set([...prior.evidence_ids, event])])) return false;
  return value.unknown_reason === (prior.knowledge === StateCertainty.Known ? InventoryUnknownReason.RecoveryRequired : prior.unknown_reason)
    && sameValue(value.reserved, prior.reserved) && value.source_id === prior.source_id && value.batch_id === prior.batch_id;
}
function affectedEntitiesMatch(context: RecoveryContext, changes: RecoveryDraft["changes"], version: number): boolean {
  const { recovery_event_id, now_ms, inventories } = context.source;
  let index = 0;
  for (const task of context.activeTasks) {
    const change = changes[index++];
    if (change?.entity_kind !== EntityKind.Task || !interruptionMatches(task, change.replacement, now_ms)) return false;
  }
  for (const inventory of sortRecoveryEntities(inventories)) {
    const operations = context.inventoryOperations(inventory);
    if (!needsInventoryRecovery(inventory, operations)) continue;
    const change = changes[index++];
    if (change?.entity_kind !== EntityKind.Inventory || !inventoryRecoveryMatches(inventory, change.replacement, operations, version, recovery_event_id)) return false;
  }
  return index === changes.length;
}
export function recoveryMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, draft: RecoveryDraft): boolean {
  try {
    const { recovery_event_id, now_ms, recovered_at, interrupted_task_ids, unresolved_operation_ids } = draft.payload;
    const context = RecoveryContext.create(recoveryInput(entities, recovery_event_id, now_ms));
    if (recovered_at !== new Date(now_ms).toISOString() || !sameValue(context.activeTasks.map(task => task.entity_id), interrupted_task_ids)
      || !sameValue(context.unresolvedOperations(), unresolved_operation_ids)) return false;
    const [device, ...others] = draft.changes;
    if (device?.entity_kind !== EntityKind.Device || !recoveredDeviceMatches(context.source.device, device.replacement, recovery_event_id, unresolved_operation_ids)) return false;
    return affectedEntitiesMatch(context, others, device.replacement.value.device_state_version);
  } catch (error) {
    if (error instanceof RecoveryPreparationError) return false;
    throw error;
  }
}
