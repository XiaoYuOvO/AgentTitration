import { MemberEffectKind } from "../../../../contracts/src/journal-schema.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";
import { UnixMilliseconds, Uuid } from "../../../../contracts/src/common.js";
import type { RecoveryInput } from "../../../../contracts/src/recovery-input.js";
import { RecoveryPreparationCode, RecoveryPreparationError } from "./recovery-types.js";

const validId = createValidator(Uuid), validTime = createValidator(UnixMilliseconds);
const active = new Set<TaskStatus>([TaskStatus.Accepted, TaskStatus.Running, TaskStatus.Pausing, TaskStatus.Paused, TaskStatus.Cancelling]);
const stockEffects = new Set<MemberEffectKind>([MemberEffectKind.Aspirate, MemberEffectKind.Transfer]);
function checkIdentities<T extends { entity_id: string }>(entities: readonly T[], valueId: (entity: T) => string): void {
  const ids = new Set<string>();
  for (const entity of entities) {
    if (entity.entity_id !== valueId(entity) || ids.has(entity.entity_id)) throw new RecoveryPreparationError(
      RecoveryPreparationCode.IdentityConflict, "Recovery entity identities are inconsistent or duplicated.");
    ids.add(entity.entity_id);
  }
}
export function sortRecoveryEntities<T extends { entity_id: string }>(entities: readonly T[]): T[] {
  return [...entities].sort((left, right) => left.entity_id < right.entity_id ? -1 : left.entity_id > right.entity_id ? 1 : 0);
}
export class RecoveryContext {
  readonly activeTasks: RecoveryInput["tasks"];
  private readonly inventoryUnresolvedOperationIds = new Map<string, Set<string>>();
  private readonly operations: Set<string>;
  private constructor(readonly source: RecoveryInput) {
    this.activeTasks = Object.freeze(sortRecoveryEntities(source.tasks.filter(task => active.has(task.value.status))));
    this.operations = new Set([...source.device.value.unresolved_effects, ...source.inventories.flatMap(inventory => inventory.value.unresolved_effects)]);
    const inventories = new Map(source.inventories.map(inventory => [inventory.entity_id, inventory]));
    for (const task of this.activeTasks) {
      const unit = task.value.inflight_unit;
      if (!unit) continue;
      this.operations.add(unit.operation_id);
      for (const member of unit.member_effects) {
        if (!stockEffects.has(member.kind)) continue;
        if (member.source_id === null || !inventories.has(member.source_id)) throw new RecoveryPreparationError(
          RecoveryPreparationCode.MissingSource, "An unresolved source effect has no matching inventory.");
        const operations = this.inventoryUnresolvedOperationIds.get(member.source_id) ?? new Set<string>();
        operations.add(unit.operation_id); this.inventoryUnresolvedOperationIds.set(member.source_id, operations);
      }
    }
  }
  static create(input: RecoveryInput): RecoveryContext {
    if (!validId(input.recovery_event_id).valid || !validTime(input.now_ms).valid) {
      throw new RecoveryPreparationError(RecoveryPreparationCode.InvalidInput, "Invalid recovery event identity or time.");
    }
    const source = immutableCopy(input);
    if (source.device.entity_id !== source.device.value.device_id) throw new RecoveryPreparationError(RecoveryPreparationCode.IdentityConflict, "Recovery device identity does not match.");
    checkIdentities(source.tasks, entity => entity.value.task_id);
    checkIdentities(source.inventories, entity => entity.value.source_id);
    return new RecoveryContext(source);
  }
  unresolvedOperations(): string[] { return [...this.operations].sort(); }
  inventoryOperations(inventory: SimulationInventoryEntity): string[] {
    return [...new Set([...inventory.value.unresolved_effects, ...(this.inventoryUnresolvedOperationIds.get(inventory.entity_id) ?? [])])].sort();
  }
}
