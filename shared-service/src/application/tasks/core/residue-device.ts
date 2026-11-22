import { CommunicationState, MotionMode } from "../../../../../contracts/src/device-results.js";
import { PhysicalBasis, StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";

export function knownStoppedResidue(device: SimulationDeviceEntity): boolean {
  const state = device.value, pump = state.resources.SYRINGE;
  return state.comm_state === CommunicationState.Synced && state.communication_generation !== null && (state.mode === MotionMode.Idle || state.mode === MotionMode.Unarmed)
    && state.unresolved_effects.length === 0 && state.liquid_path.knowledge === StateCertainty.Known
    && BigInt(state.liquid_path.syringe_contents.value.volume_nl.numerator) > 0n
    && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value && pump.position.knowledge === StateCertainty.Known;
}
export function clearedResidueDevice(device: SimulationDeviceEntity, commit_id: string, next: (version: number) => number): SimulationDeviceEntity {
  const path = device.value.liquid_path;
  if (path.knowledge !== StateCertainty.Known) throw new Error("针筒余液状态未知。");
  const version = next(device.value.device_state_version);
  return { ...device, version: next(device.version), value: { ...device.value, device_state_version: version,
    liquid_path: { ...path, version: next(path.version), last_source: null, skip_basis: null, evidence_ids: [...new Set([...path.evidence_ids, commit_id])],
      syringe_contents: { ...path.syringe_contents, basis: PhysicalBasis.OperatorDeclared, evidence_ids: [commit_id], device_state_version: version,
        value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } } } } };
}
