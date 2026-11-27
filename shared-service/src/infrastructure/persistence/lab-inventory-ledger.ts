import { EntityKind } from "../../../../contracts/src/common.js";
import { InventoryUnknownReason, type SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import type { LabCommitDraft } from "../../../../contracts/src/lab-data-commit.js";
import { LabDataSchemaName } from "../../../../contracts/src/lab-data.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SourceContainer } from "../../../../contracts/src/sources.js";

export function initialExecutionInventory(source: SourceContainer, mock: boolean) {
  return { entity_kind: EntityKind.Inventory, entity_id: source.source_id, version: 1,
    value: { schema_version: 1, mock, source_id: source.source_id, batch_id: source.batch_id,
      reserved: { numerator: "0", denominator: "1" }, device_state_version: null,
      knowledge: StateCertainty.Unknown, remaining: null, basis: null, evidence_ids: [], candidate: null,
      unknown_reason: InventoryUnknownReason.Uninitialized, unresolved_effects: [] } } as const satisfies SimulationInventoryEntity;
}

function requireEditable(entity: SimulationInventoryEntity | undefined): asserts entity is SimulationInventoryEntity {
  if (!entity || entity.value.reserved.numerator !== "0" || entity.value.unresolved_effects.length) {
    throw new Error("来源库存不存在或仍有未决影响。");
  }
}

export function prepareLabInventories(changes: LabCommitDraft["payload"]["changes"], device: SimulationDeviceEntity | undefined,
  current: ReadonlyMap<string, SimulationInventoryEntity>): SimulationInventoryEntity[] {
  if (!device) throw new Error("执行库存缺少设备。");
  const next = new Map<string, SimulationInventoryEntity>();
  for (const change of changes) {
    if (change.section !== LabDataSchemaName.Sources) continue;
    const key = change.id.toLowerCase(), existing = current.get(key);
    if (change.expected_version > 0) requireEditable(existing);
    else {
      if (existing) throw new Error("新增来源的库存身份已占用。");
      next.set(key, initialExecutionInventory(change.record, device.value.mock));
    }
  }
  for (const change of changes) {
    if (change.section !== LabDataSchemaName.Inventory) continue;
    const key = change.id.toLowerCase(), entity = next.get(key) ?? current.get(key);
    requireEditable(entity);
    if (entity.version !== change.expected_version) throw new Error("来源库存版本已变化。");
    const { record, adjustment } = change;
    const batch_id = adjustment.action === LabDataSchemaName.ReplaceBatch ? adjustment.new_batch : entity.value.batch_id;
    next.set(key, { ...entity, version: record.version, value: { ...entity.value, knowledge: StateCertainty.Known,
      remaining: record.remaining, basis: record.basis, evidence_ids: record.evidence_ids, batch_id,
      candidate: null, unknown_reason: null, unresolved_effects: [], device_state_version: null } });
  }
  return [...next.values()];
}
