import { PhysicalBasis, StateCertainty } from "../../../../contracts/src/physical-state.js";
import { LiquidPathInvalidationReason } from "../../../../contracts/src/liquid-path.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationLiquidResetDraft } from "../../../../contracts/src/simulation-liquid-reset.js";
import { sameValue } from "../../domain/collections.js";
import { readySimulationLiquidPath, SimulationLiquidResetError } from "../../application/device/prepare-simulation-liquid-reset.js";

export function simulationLiquidGenerationKey(draft: SimulationLiquidResetDraft): string { return `${draft.payload.device_id}/${draft.payload.communication_generation}`; }
function emptySyringeMatches(draft: SimulationLiquidResetDraft): boolean {
  const next = draft.changes[0].replacement.value, contents = next.liquid_path.syringe_contents;
  return sameValue(contents, { knowledge: StateCertainty.Known, basis: PhysicalBasis.SimulationDeclared,
    device_state_version: next.device_state_version, value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null },
    evidence_ids: [draft.payload.reset_event_id], candidate: null, unknown_reason: null });
}
export function simulationLiquidResetMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, unfinished_task_ids: readonly string[], draft: SimulationLiquidResetDraft): boolean {
  const device = entities.get(`device/${draft.payload.device_id}`); if (device?.entity_kind !== EntityKind.Device) return false;
  const inventories = [...entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
  try {
    const { reset_event_id, communication_generation } = draft.payload;
    const valve = readySimulationLiquidPath({ device, inventories, unfinished_task_ids, communication_generation });
    const next = draft.changes[0].replacement.value, path = next.liquid_path, contents = path.syringe_contents;
    if (draft.correlation.communication_generation !== communication_generation || !emptySyringeMatches(draft)) return false;
    return sameValue(next, { ...device.value, device_state_version: device.value.device_state_version + 1, liquid_path: path })
      && sameValue(path, { ...device.value.liquid_path, version: device.value.liquid_path.version + 1, knowledge: StateCertainty.Known, valve,
        syringe_contents: contents, last_source: null, last_completed_action: null, skip_basis: null, evidence_ids: [reset_event_id],
        invalidated_by: { operation_id: draft.correlation.operation_id, event_id: reset_event_id, reason: LiquidPathInvalidationReason.ExternalOperation } });
  } catch (error) { if (error instanceof SimulationLiquidResetError) return false; throw error; }
}
