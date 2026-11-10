import { EntityKind } from "../../../../contracts/src/common.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationLiquidResetDraft } from "../../../../contracts/src/simulation-liquid-reset.js";
import { sameValue } from "../../domain/collections.js";
import { prepareSimulationLiquidReset, SimulationLiquidResetError } from "../../application/device/prepare-simulation-liquid-reset.js";

export function simulationLiquidGenerationKey(draft: SimulationLiquidResetDraft): string { return `${draft.payload.device_id}/${draft.payload.communication_generation}`; }
export function simulationLiquidResetMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, unfinished_task_ids: readonly string[], draft: SimulationLiquidResetDraft): boolean {
  const device = entities.get(`device/${draft.payload.device_id}`); if (device?.entity_kind !== EntityKind.Device) return false;
  const inventories = [...entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
  try {
    return sameValue(draft, prepareSimulationLiquidReset({ device, inventories, unfinished_task_ids, commit_id: draft.commit_id,
      reset_event_id: draft.payload.reset_event_id, operation_id: draft.correlation.operation_id,
      service_instance_id: draft.payload.service_instance_id, communication_generation: draft.payload.communication_generation }));
  } catch (error) { if (error instanceof SimulationLiquidResetError) return false; throw error; }
}
