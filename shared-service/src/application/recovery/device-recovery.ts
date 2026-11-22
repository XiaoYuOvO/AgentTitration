import { CommunicationState, CounterSource } from "../../../../contracts/src/device-results.js";
import { LiquidPathInvalidationReason } from "../../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity, ResourcePhysicalState } from "../../../../contracts/src/simulation-device.js";
import type { SyringeContents } from "../../../../contracts/src/liquid-path.js";
import { recoverPhysical } from "./physical-recovery.js";
import { nextRecoveryVersion } from "./recovery-types.js";

function mapRecord<K extends string, V, R>(source: Readonly<Record<K, V>>, transform: (value: V) => R): Record<K, R> {
  const result = {} as Record<K, R>;
  for (const key in source) result[key] = transform(source[key]);
  return result;
}
export function recoveredResource(resource: ResourcePhysicalState, version: number, event_id: string): ResourcePhysicalState {
  return { resource_version: null, counter_source: CounterSource.Unknown, reference: recoverPhysical<Exclude<ResourcePhysicalState["reference"]["value"], null>>(resource.reference, version, event_id),
    position: recoverPhysical<number>(resource.position, version, event_id), board_position: recoverPhysical<number>(resource.board_position, version, event_id),
    stopped: recoverPhysical<boolean>(resource.stopped, version, event_id) };
}
export function recoverDevice(entity: SimulationDeviceEntity, event_id: string, unresolved_effects: readonly string[]): SimulationDeviceEntity {
  const value = entity.value, version = nextRecoveryVersion(value.device_state_version), liquid = value.liquid_path;
  return { ...entity, version: nextRecoveryVersion(entity.version), value: { ...value, device_state_version: version,
    comm_state: CommunicationState.Unsynced, communication_generation: null, protocol_state_version: null, platform_version: null, mode: null,
    armed: recoverPhysical<boolean>(value.armed, version, event_id),
    resources: mapRecord(value.resources, resource => recoveredResource(resource, version, event_id)),
    capabilities: mapRecord(value.capabilities, capability => recoverPhysical<boolean>(capability, version, event_id)),
    unresolved_effects, liquid_path: { ...liquid, version: nextRecoveryVersion(liquid.version), knowledge: StateCertainty.Unknown,
      syringe_contents: recoverPhysical<Extract<SyringeContents, { knowledge: StateCertainty.Known }>["value"]>(liquid.syringe_contents, version, event_id),
      valve: { valve_version: null, output_us: recoverPhysical<number>(liquid.valve.output_us, version, event_id) }, skip_basis: null,
      invalidated_by: { operation_id: null, event_id, reason: LiquidPathInvalidationReason.RecoveryRequired },
      evidence_ids: [...new Set([...liquid.evidence_ids, event_id])] },
  } };
}
