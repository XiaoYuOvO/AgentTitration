import { EntityKind, Uuid } from "../../../../contracts/src/common.js";
import { CommunicationState, CounterSource } from "../../../../contracts/src/device-results.js";
import { PhysicalKnowledge, PhysicalUnknownReason } from "../../../../contracts/src/physical-state.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { createValidator } from "../../../../contracts/src/validation.js";

const validateUuid = createValidator(Uuid);
export function createInitialSimulationDevice(device_id: string): SimulationDeviceEntity & Readonly<{ version: 1 }> {
  if (!validateUuid(device_id).valid) throw new Error("Invalid device identity.");
  const unknown = { knowledge: PhysicalKnowledge.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: 1,
    candidate: null, unknown_reason: PhysicalUnknownReason.Uninitialized } as const;
  const resource = { resource_version: null, reference: unknown, position: unknown, board_position: unknown,
    counter_source: CounterSource.Unknown, stopped: unknown };
  return { entity_kind: EntityKind.Device, entity_id: device_id, version: 1, value: {
    schema_version: 1, mock: true, device_id, device_mode: DeviceMode.Simulated, hardware_verified: false,
    device_state_version: 1, protocol_state_version: null, platform_version: null, comm_state: CommunicationState.Unsynced,
    communication_generation: null, armed: unknown, mode: null,
    resources: { X: resource, Y: resource, Z: resource, SYRINGE: resource, WATER: resource, UV: resource, CAMERA: resource, RACK: resource },
    capabilities: { X: unknown, Y: unknown, Z: unknown, SYRINGE: unknown, WATER: unknown, UV: unknown, CAMERA: unknown,
      RACK: unknown, PLATFORM: unknown, VALVE: unknown, PAR_MOVE_WATER: unknown, PAR_SYRINGE_WATER: unknown },
    liquid_path: { version: 1, knowledge: PhysicalKnowledge.Unknown, syringe_contents: unknown,
      valve: { valve_version: null, output_us: unknown }, last_source: null, last_completed_action: null,
      skip_basis: null, invalidated_by: null, evidence_ids: [] }, unresolved_effects: [],
  } };
}
