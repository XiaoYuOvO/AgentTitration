import { MAX_MOTOR_SPEED, DeviceResource } from "../../../../contracts/src/device.js";
import type { CapabilityResource, Pump } from "../../../../contracts/src/device.js";
import { CapabilityUnit } from "../../../../contracts/src/device-results.js";
import type { CapabilityPayload } from "../../../../contracts/src/device-results.js";

type Definition = Omit<CapabilityPayload, "page" | "next_page" | "resource">;
export type SimulatedPositionResource = Pump | DeviceResource.X | DeviceResource.Y | DeviceResource.Z | DeviceResource.Rack;
type PumpLimits = Readonly<{ min_position: number; max_position: number; max_delta: number; min_speed: number; max_speed: number }>;
const unsupported: Definition = Object.freeze({ unit: CapabilityUnit.None, can_move: false, can_home: false, can_abort: false, can_halt: false,
  can_report_executed_steps: false, ref_required: false, min_position: null, max_position: null, max_delta: null, min_speed: null, max_speed: null, verified: false });
const pumping: Definition & PumpLimits = Object.freeze({ unit: CapabilityUnit.Step, can_move: true, can_home: false, can_abort: false, can_halt: false,
  can_report_executed_steps: true, ref_required: true, min_position: -1000000000, max_position: 1000000000,
  max_delta: 1000000, min_speed: 1, max_speed: MAX_MOTOR_SPEED, verified: true });
const pumps: Readonly<Record<Pump, Definition & PumpLimits>> = Object.freeze({
  [DeviceResource.Syringe]: Object.freeze({ ...pumping, min_position: 0, max_position: 200000, max_delta: 200000 }),
  [DeviceResource.Water]: pumping, [DeviceResource.Uv]: pumping,
});
export function simulatedPumpLimits(pump: Pump): PumpLimits { return pumps[pump]; }
const axisMotion: Definition & PumpLimits = Object.freeze({ ...pumping, min_position: -1000000, max_position: 1000000 });
const positions: Readonly<Record<SimulatedPositionResource, Definition & PumpLimits>> = Object.freeze({ ...pumps,
  [DeviceResource.X]: axisMotion, [DeviceResource.Y]: axisMotion, [DeviceResource.Z]: Object.freeze({ ...axisMotion, can_home: true }), [DeviceResource.Rack]: axisMotion });
export function simulatedPositionLimits(resource: SimulatedPositionResource): PumpLimits { return positions[resource]; }
const valve: Definition = Object.freeze({ unit: CapabilityUnit.Us, can_move: true, can_home: false, can_abort: false, can_halt: false,
  can_report_executed_steps: false, ref_required: false, min_position: 500, max_position: 2500,
  max_delta: null, min_speed: null, max_speed: null, verified: true });
const definitions: Readonly<Record<CapabilityResource, Definition>> = Object.freeze({
  [DeviceResource.Platform]: axisMotion, [DeviceResource.X]: { ...axisMotion, can_home: true }, [DeviceResource.Y]: { ...axisMotion, can_home: true }, [DeviceResource.Z]: Object.freeze({ ...axisMotion, can_home: true }),
  [DeviceResource.Syringe]: pumps[DeviceResource.Syringe], [DeviceResource.Water]: pumps[DeviceResource.Water], [DeviceResource.Uv]: pumps[DeviceResource.Uv], [DeviceResource.Camera]: unsupported,
  [DeviceResource.Rack]: axisMotion, [DeviceResource.Valve]: valve, [DeviceResource.ParMoveWater]: unsupported,
  [DeviceResource.ParSyringeWater]: Object.freeze({ ...unsupported, can_move: true, can_report_executed_steps: true, ref_required: true, verified: true }),
});
const order: readonly CapabilityResource[] = Object.freeze([DeviceResource.Platform, DeviceResource.X, DeviceResource.Y, DeviceResource.Z,
  DeviceResource.Syringe, DeviceResource.Water, DeviceResource.Uv, DeviceResource.Camera, DeviceResource.Rack, DeviceResource.Valve,
  DeviceResource.ParMoveWater, DeviceResource.ParSyringeWater]);
export function simulatedCapabilityPage(page: number, valveMinimum = 500): CapabilityPayload | null {
  const resource = order[page];
  return resource === undefined ? null : { ...definitions[resource], ...(resource === DeviceResource.Valve ? { min_position: valveMinimum } : {}), page, next_page: page + 1 === order.length ? -1 : page + 1, resource };
}
