import { describe, expect, it } from "vitest";
import { SimulationDeviceEntitySchema, SimulationDeviceSchema } from "../../contracts/src/simulation-device.js";
import { createValidator } from "../../contracts/src/validation.js";

const id = "00000000-0000-4000-8000-000000000001";
const unknown = { knowledge: "unknown", value: null, basis: null, evidence_ids: [], device_state_version: 1,
  candidate: null, unknown_reason: "uninitialized" };
const known = { knowledge: "known", basis: "board_reported", evidence_ids: [id], device_state_version: 1,
  candidate: null, unknown_reason: null };
const resourceNames = ["X", "Y", "Z", "SYRINGE", "WATER", "UV", "CAMERA", "RACK"];
const capabilityNames = [...resourceNames, "PLATFORM", "VALVE", "PAR_MOVE_WATER", "PAR_SYRINGE_WATER"];
const resource = { resource_version: null, reference: unknown, position: unknown, board_position: unknown,
  counter_source: "UNKNOWN", stopped: unknown };
const device = { schema_version: 1, mock: true, device_id: id, device_mode: "simulated", hardware_verified: false,
  device_state_version: 1, protocol_state_version: null, platform_version: null,
  comm_state: "UNSYNCED", communication_generation: null, armed: unknown, mode: null,
  resources: Object.fromEntries(resourceNames.map((name) => [name, resource])),
  capabilities: Object.fromEntries(capabilityNames.map((name) => [name, unknown])),
  liquid_path: { version: 1, knowledge: "unknown", syringe_contents: unknown,
    valve: { valve_version: null, output_us: unknown }, last_source: null, last_completed_action: null,
    skip_basis: null, invalidated_by: null, evidence_ids: [] }, unresolved_effects: [] };
const check = createValidator(SimulationDeviceSchema);

describe("模拟设备与独立资源事实", () => {
  it("未观察设备保留未知，允许逐项建立参考位置与停止证据", () => {
    expect(check(device).valid).toBe(true);
    expect(check({ ...device, comm_state: "SYNCED", communication_generation: id,
      protocol_state_version: 1, platform_version: 1, mode: "IDLE", armed: { ...known, value: true },
      resources: { ...device.resources, X: { resource_version: 2, reference: { ...known, value: "MANUAL" },
        position: { ...known, value: -2147483648 }, board_position: unknown, counter_source: "UNKNOWN",
        stopped: { ...known, value: true } } },
      capabilities: { ...device.capabilities, X: { ...known, value: false } }, unresolved_effects: [id],
    }).valid).toBe(true);
  });

  it("8资源与12能力必须齐全且关闭其他键", () => {
    const { X: removedResource, ...resources } = device.resources;
    const { PAR_MOVE_WATER: removedCapability, ...capabilities } = device.capabilities;
    expect(removedResource).toEqual(resource);
    expect(removedCapability).toEqual(unknown);
    expect(check({ ...device, resources }).valid).toBe(false);
    expect(check({ ...device, capabilities }).valid).toBe(false);
    expect(check({ ...device, resources: { ...device.resources, B1: resource } }).valid).toBe(false);
    expect(check({ ...device, capabilities: { ...device.capabilities, SYSTEM: unknown } }).valid).toBe(false);
  });

  it("主机和协议版本各守范围，模拟模型不接收实机验证标记", () => {
    expect(check({ ...device, device_state_version: Number.MAX_SAFE_INTEGER }).valid).toBe(true);
    for (const change of [{ device_state_version: 0 }, { protocol_state_version: 2147483648 },
      { hardware_verified: true }, { mock: false }, { device_mode: "real" }, { mode: "UNKNOWN" },
      { unresolved_effects: [id, id] }, { extra: true }]) expect(check({ ...device, ...change }).valid).toBe(false);
    expect(check({ ...device, resources: { ...device.resources, X: { ...resource, position: { ...known, value: 2147483648 } } } }).valid).toBe(false);
    expect(check({ ...device, resources: { ...device.resources, X: { ...resource, reference: { ...known, value: "UNKNOWN" } } } }).valid).toBe(false);
    const entity = { entity_kind: "device", entity_id: id, version: 1, value: device };
    const checkEntity = createValidator(SimulationDeviceEntitySchema);
    expect(checkEntity(entity).valid).toBe(true);
    expect(checkEntity({ ...entity, version: 0 }).valid).toBe(false);
    expect(checkEntity({ ...entity, extra: true }).valid).toBe(false);
  });
});
