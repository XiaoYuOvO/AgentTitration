import { CommunicationState } from "../../../../contracts/src/device-results.js";
import { LiquidPathInvalidationReason } from "../../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { recoveredResource } from "../../application/recovery/device-recovery.js";
import { recoverPhysical } from "../../application/recovery/physical-recovery.js";
import { nextRecoveryVersion as next } from "../../application/recovery/recovery-types.js";
import { sameValue } from "../../domain/collections.js";

type State = SimulationDeviceEntity["value"];
function resourceEvidence(before: State, after: State, version: number, event: string): boolean {
  const resources = Object.keys(before.resources) as (keyof State["resources"])[];
  const capabilities = Object.keys(before.capabilities) as (keyof State["capabilities"])[];
  return resources.every(key => sameValue(after.resources[key], recoveredResource(before.resources[key], version, event)))
    && capabilities.every(key => sameValue(after.capabilities[key], recoverPhysical(before.capabilities[key], version, event)));
}
function liquidRecovery(before: State["liquid_path"], after: State["liquid_path"], version: number, event: string): boolean {
  return after.version === next(before.version) && after.knowledge === StateCertainty.Unknown && after.skip_basis === null
    && sameValue(after.invalidated_by, { operation_id: null, event_id: event, reason: LiquidPathInvalidationReason.RecoveryRequired })
    && sameValue(after.evidence_ids, [...new Set([...before.evidence_ids, event])])
    && sameValue(after.syringe_contents, recoverPhysical(before.syringe_contents, version, event))
    && sameValue(after.valve, { valve_version: null, output_us: recoverPhysical(before.valve.output_us, version, event) })
    && sameValue(after.last_source, before.last_source) && sameValue(after.last_completed_action, before.last_completed_action);
}
function disconnected(state: State): boolean {
  return state.comm_state === CommunicationState.Unsynced && state.communication_generation === null && state.protocol_state_version === null
    && state.platform_version === null && state.mode === null;
}
export function recoveredDeviceMatches(current: SimulationDeviceEntity, replacement: SimulationDeviceEntity, event: string, operations: readonly string[]): boolean {
  const before = current.value, after = replacement.value, version = next(before.device_state_version);
  if (!disconnected(after) || after.device_state_version !== version) return false;
  if (!sameValue(after.unresolved_effects, operations) || !sameValue(after.armed, recoverPhysical(before.armed, version, event))) return false;
  if (!resourceEvidence(before, after, version, event) || !liquidRecovery(before.liquid_path, after.liquid_path, version, event)) return false;
  return sameValue(before, { ...after, device_state_version: before.device_state_version, comm_state: before.comm_state,
    communication_generation: before.communication_generation, protocol_state_version: before.protocol_state_version, platform_version: before.platform_version,
    mode: before.mode, armed: before.armed, resources: before.resources, capabilities: before.capabilities, liquid_path: before.liquid_path, unresolved_effects: before.unresolved_effects });
}
