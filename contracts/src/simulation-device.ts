import { EntityKind } from "./common.js";
import { ReferenceKind, CounterSource, CommunicationState, MotionMode } from "./device-results.js";
import { DeviceMode } from "./simulation.js";
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger, SchemaVersion, Sha256, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { BoardSchema, CapabilityResourceSchema, ProtocolVersion, ReferenceResourceSchema, Steps } from "./device.js";
import { LiquidPathSchema } from "./liquid-path.js";
import { createPhysicalStateSchema } from "./physical-state.js";

export const ResourcePhysicalStateSchema = Type.Object({
  resource_version: Type.Union([ProtocolVersion, Type.Null()]),
  reference: createPhysicalStateSchema(Type.Union([Type.Literal(ReferenceKind.None), Type.Literal(ReferenceKind.Home), Type.Literal(ReferenceKind.Manual)])),
  position: createPhysicalStateSchema(Steps), board_position: createPhysicalStateSchema(Steps),
  counter_source: Type.Union([Type.Literal(CounterSource.Command), Type.Literal(CounterSource.Encoder), Type.Literal(CounterSource.Unknown)]),
  stopped: createPhysicalStateSchema(Type.Boolean()),
}, { additionalProperties: false });
const mode = Type.Enum(MotionMode);
const protocolVersion = Type.Union([ProtocolVersion, Type.Null()]);
const identityFields = {
  schema_version: SchemaVersion, device_id: Uuid,
  device_state_version: PositiveInteger, protocol_state_version: protocolVersion, platform_version: protocolVersion,
  comm_state: Type.Union([Type.Literal(CommunicationState.Unsynced), Type.Literal(CommunicationState.Synced)]),
  communication_generation: Type.Union([Uuid, Type.Null()]),
  armed: createPhysicalStateSchema(Type.Boolean()), mode: Type.Union([mode, Type.Null()]),
  board_enables: Type.Optional(Type.Partial(Type.Record(BoardSchema, Type.Object({ generation: Uuid, event_id: Uuid }, { additionalProperties: false })))),
  startup_disarm_check: Type.Optional(Type.Object({ action_id: Uuid, device_state_version: PositiveInteger }, { additionalProperties: false })),
  z_home_capability: Type.Optional(Type.Object({ generation: Uuid, event_id: Uuid, verified: Type.Boolean() }, { additionalProperties: false })),
  resources: Type.Record(ReferenceResourceSchema, ResourcePhysicalStateSchema, { additionalProperties: false }),
  capabilities: Type.Record(CapabilityResourceSchema, createPhysicalStateSchema(Type.Boolean()), { additionalProperties: false }),
  liquid_path: LiquidPathSchema, unresolved_effects: Type.Array(Uuid, { uniqueItems: true }),
};
export const SimulationDeviceSchema = Type.Union([
  Type.Object({ ...identityFields, mock: Type.Literal(true), device_mode: Type.Literal(DeviceMode.Simulated), hardware_verified: Type.Literal(false) }, { additionalProperties: false }),
  Type.Object({ ...identityFields, mock: Type.Literal(false), device_mode: Type.Literal(DeviceMode.PicoField), hardware_verified: Type.Literal(true),
    snapshot_hash: Sha256 }, { additionalProperties: false }),
]);
export const SimulationDeviceEntitySchema = Type.Object({
  entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid, version: PositiveInteger, value: SimulationDeviceSchema,
}, { additionalProperties: false });
export type ResourcePhysicalState = DeepReadonly<Static<typeof ResourcePhysicalStateSchema>>;
export type SimulationDevice = DeepReadonly<Static<typeof SimulationDeviceSchema>>;
export type SimulationDeviceEntity = DeepReadonly<Static<typeof SimulationDeviceEntitySchema>>;
