import type { LiquidPath } from "../../../../contracts/src/liquid-path.js";
import { PhysicalBasis, StateCertainty } from "../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { sameFieldsExcept, sameValue } from "../../domain/collections.js";

type KnownPath = Extract<LiquidPath, { knowledge: StateCertainty.Known }>;
function declaredEmpty(before: KnownPath, after: KnownPath, event_id: string, device_version: number): boolean {
  const contents = after.syringe_contents;
  return contents.basis === PhysicalBasis.OperatorDeclared && contents.device_state_version === device_version
    && sameValue(contents.evidence_ids, [event_id])
    && sameValue(contents.value, { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null })
    && sameFieldsExcept(before.syringe_contents, contents, ["basis", "device_state_version", "evidence_ids", "value"]);
}
function clearedPathMatches(before: LiquidPath, after: LiquidPath, event_id: string, device_version: number): boolean {
  if (before.knowledge !== StateCertainty.Known || after.knowledge !== StateCertainty.Known) return false;
  return after.version === before.version + 1 && after.last_source === null && after.skip_basis === null
    && sameValue(after.evidence_ids, [...new Set([...before.evidence_ids, event_id])])
    && sameFieldsExcept(before, after, ["version", "last_source", "skip_basis", "evidence_ids", "syringe_contents"])
    && declaredEmpty(before, after, event_id, device_version);
}
export function clearedResidueMatches(before: SimulationDeviceEntity, after: SimulationDeviceEntity, event_id: string): boolean {
  const version = after.value.device_state_version;
  return after.entity_id === before.entity_id && after.version === before.version + 1 && version === before.value.device_state_version + 1
    && clearedPathMatches(before.value.liquid_path, after.value.liquid_path, event_id, version)
    && sameFieldsExcept(before.value, after.value, ["device_state_version", "liquid_path"]);
}
