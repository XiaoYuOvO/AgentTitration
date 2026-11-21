import type { RecoveryInput } from "../../../../contracts/src/recovery-input.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import type { SimulationEntityChange } from "../../../../contracts/src/simulation-commit.js";
import { recoverDevice } from "./device-recovery.js";
import { interruptTask, recoverInventory } from "./entity-recovery.js";
import { RecoveryContext, sortRecoveryEntities } from "./recovery-context.js";
import type { RecoveryCandidate } from "./recovery-types.js";

export function prepareSimulationRecovery(input: RecoveryInput): RecoveryCandidate {
  const context = RecoveryContext.create(input), { source } = context;
  const unresolved_operation_ids = context.unresolvedOperations();
  const device = recoverDevice(source.device, source.recovery_event_id, unresolved_operation_ids);
  const changes: SimulationEntityChange[] = [{ entity_kind: EntityKind.Device, entity_id: source.device.entity_id,
    expected_version: source.device.version, replacement: device }];
  for (const task of context.activeTasks) changes.push({ entity_kind: EntityKind.Task, entity_id: task.entity_id,
    expected_version: task.version, replacement: interruptTask(task, source.now_ms) });
  for (const inventory of sortRecoveryEntities(source.inventories)) {
    const recovered = recoverInventory(inventory, context.inventoryOperations(inventory), device.value.device_state_version, source.recovery_event_id);
    if (recovered) changes.push({ entity_kind: EntityKind.Inventory, entity_id: inventory.entity_id, expected_version: inventory.version, replacement: recovered });
  }
  return { recovery_event_id: source.recovery_event_id, recovered_at: new Date(source.now_ms).toISOString(), changes,
    interrupted_task_ids: context.activeTasks.map(task => task.entity_id), unresolved_operation_ids };
}
