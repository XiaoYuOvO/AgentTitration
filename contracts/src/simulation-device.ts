import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger, SchemaVersion, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { CapabilityResourceSchema, ProtocolVersion, ReferenceResourceSchema, Steps } from "./device.js";
import { LiquidPathSchema } from "./liquid-path.js";
import { createPhysicalStateSchema } from "./physical-state.js";

export const ResourcePhysicalStateSchema = Type.Object({
  resource_version: Type.Union([ProtocolVersion, Type.Null()]),
  reference: createPhysicalStateSchema(Type.Union([Type.Literal("NONE"), Type.Literal("HOME"), Type.Literal("MANUAL")])),
  position: createPhysicalStateSchema(Steps), board_position: createPhysicalStateSchema(Steps),
  counter_source: Type.Union([Type.Literal("COMMAND"), Type.Literal("ENCODER"), Type.Literal("UNKNOWN")]),
  stopped: createPhysicalStateSchema(Type.Boolean()),
}, { additionalProperties: false });
const mode = Type.Union(([
  "UNARMED", "IDLE", "RUNNING", "ABORTING", "HALTING", "HOLD", "FAULT",
] as const).map((value) => Type.Literal(value)));
const protocolVersion = Type.Union([ProtocolVersion, Type.Null()]);
export const SimulationDeviceSchema = Type.Object({
  schema_version: SchemaVersion, mock: Type.Literal(true), device_id: Uuid,
  device_mode: Type.Literal("simulated"), hardware_verified: Type.Literal(false),
  device_state_version: PositiveInteger, protocol_state_version: protocolVersion, platform_version: protocolVersion,
  comm_state: Type.Union([Type.Literal("UNSYNCED"), Type.Literal("SYNCED")]),
  communication_generation: Type.Union([Uuid, Type.Null()]),
  armed: createPhysicalStateSchema(Type.Boolean()), mode: Type.Union([mode, Type.Null()]),
  resources: Type.Record(ReferenceResourceSchema, ResourcePhysicalStateSchema, { additionalProperties: false }),
  capabilities: Type.Record(CapabilityResourceSchema, createPhysicalStateSchema(Type.Boolean()), { additionalProperties: false }),
  liquid_path: LiquidPathSchema, unresolved_effects: Type.Array(Uuid, { uniqueItems: true }),
}, { additionalProperties: false });
export const SimulationDeviceEntitySchema = Type.Object({
  entity_kind: Type.Literal("device"), entity_id: Uuid, version: PositiveInteger, value: SimulationDeviceSchema,
}, { additionalProperties: false });
export type ResourcePhysicalState = DeepReadonly<Static<typeof ResourcePhysicalStateSchema>>;
export type SimulationDevice = DeepReadonly<Static<typeof SimulationDeviceSchema>>;
export type SimulationDeviceEntity = DeepReadonly<Static<typeof SimulationDeviceEntitySchema>>;
