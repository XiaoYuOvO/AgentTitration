import { Type } from "@sinclair/typebox";
import type { Static, TProperties } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger } from "./common.js";
import type { DeepReadonly } from "./common.js";

export const ProtocolVersion = Type.Integer({ minimum: 1, maximum: 2_147_483_647 });
export const RequestId = ProtocolVersion;
export const Steps = Type.Integer({ minimum: -2_147_483_648, maximum: 2_147_483_647 });
export const BoardSchema = Type.Union([Type.Literal("B1"), Type.Literal("B2")]);
export const PumpSchema = Type.Union([Type.Literal("SYRINGE"), Type.Literal("WATER"), Type.Literal("UV")]);
export const ReferenceResourceSchema = Type.Union([
  Type.Literal("X"), Type.Literal("Y"), Type.Literal("Z"),
  Type.Literal("SYRINGE"), Type.Literal("WATER"), Type.Literal("UV"),
  Type.Literal("CAMERA"), Type.Literal("RACK"),
]);
export const StateResourceSchema = Type.Union([
  ReferenceResourceSchema, Type.Literal("SYSTEM"), Type.Literal("PLATFORM"), Type.Literal("VALVE"),
]);
export const CapabilityResourceSchema = Type.Union([
  ReferenceResourceSchema, Type.Literal("PLATFORM"), Type.Literal("VALVE"),
  Type.Literal("PAR_MOVE_WATER"), Type.Literal("PAR_SYRINGE_WATER"),
]);
export const Identifier = Type.String({ pattern: "^[A-Za-z0-9._-]+(?![\\s\\S])", minLength: 1, maxLength: 256 });

function command<const O extends string, P extends TProperties>(operation: O, params: P) {
  return Type.Object(
    { operation: Type.Literal(operation), params: Type.Object(params, { additionalProperties: false }) },
    { additionalProperties: false },
  );
}

const pumpFields = {
  pump: PumpSchema,
  delta_steps: Steps,
  speed_raw: NonNegativeInteger,
  pump_version: ProtocolVersion,
  valve_version: Type.Integer({ minimum: 0, maximum: 2_147_483_647 }),
  timeout_ms: PositiveInteger,
};
export const PumpMoveSchema = command("PMOVE", pumpFields);
export const MoveXySchema = command("MXY", {
  dx: Steps, dy: Steps, sx: NonNegativeInteger, sy: NonNegativeInteger,
  platform_version: ProtocolVersion, timeout_ms: PositiveInteger,
});
export const HaltSchema = Type.Object(
  {
    operation: Type.Literal("HALT"),
    params: Type.Union([
      Type.Object({ target_id: RequestId, state_version: Type.Literal(0) }, { additionalProperties: false }),
      Type.Object({ target_id: Type.Literal(0), state_version: ProtocolVersion }, { additionalProperties: false }),
    ]),
  },
  { additionalProperties: false },
);
export const ParallelSchema = command("PAR", {
  count: Type.Literal(2),
  members: Type.Union([
    Type.Tuple([MoveXySchema, command("PMOVE", { ...pumpFields, pump: Type.Literal("WATER") })]),
    Type.Tuple([
      command("PMOVE", { ...pumpFields, pump: Type.Literal("SYRINGE") }),
      command("PMOVE", { ...pumpFields, pump: Type.Literal("WATER") }),
    ]),
  ]),
});
export const NativeCommandSchema = Type.Union([
  command("PING", {}),
  command("CAPS", { page: NonNegativeInteger }),
  command("STATE", { resource: StateResourceSchema }),
  command("RESULT", { target_id: RequestId }),
  command("ARM", { state_version: ProtocolVersion, profile_version: ProtocolVersion }),
  command("DISARM", { state_version: ProtocolVersion }),
  command("REF", { resource: ReferenceResourceSchema, position_steps: Steps, resource_version: ProtocolVersion }),
  command("RECOVER", { state_version: ProtocolVersion, profile_version: ProtocolVersion }),
  HaltSchema,
  command("ABORT", { target_id: RequestId }),
  command("PROBE", { board: BoardSchema, timeout_ms: PositiveInteger }),
  command("ENABLE", { board: BoardSchema }),
  command("HOME", { group: Identifier, speed_raw: NonNegativeInteger, timeout_ms: PositiveInteger }),
  MoveXySchema,
  command("MZ", { dz: Steps, speed_raw: NonNegativeInteger, z_version: ProtocolVersion, timeout_ms: PositiveInteger }),
  PumpMoveSchema,
  command("CMOVE", { delta_steps: Steps, speed_raw: NonNegativeInteger, camera_version: ProtocolVersion, timeout_ms: PositiveInteger }),
  command("RMOVE", { delta_steps: Steps, speed_raw: NonNegativeInteger, rack_version: ProtocolVersion, timeout_ms: PositiveInteger }),
  command("VALVE", { pulse_width_us: NonNegativeInteger, settle_ms: NonNegativeInteger, valve_version: ProtocolVersion }),
  ParallelSchema,
]);
export const SyncCommandSchema = command("SYNC", {
  challenge: Type.String({ pattern: "^[0-9a-f]{32}$", minLength: 32, maxLength: 32 }),
});

export type Board = Static<typeof BoardSchema>;
export type Pump = Static<typeof PumpSchema>;
export type StateResource = Static<typeof StateResourceSchema>;
export type ReferenceResource = Static<typeof ReferenceResourceSchema>;
export type CapabilityResource = Static<typeof CapabilityResourceSchema>;
export type NativeCommandDescription = DeepReadonly<Static<typeof NativeCommandSchema>>;
export type NativeOperation = NativeCommandDescription["operation"];
export type NativeCommandOf<O extends NativeOperation> = Extract<NativeCommandDescription, { operation: O }>;
export type NativeParamsMap = { [O in NativeOperation]: NativeCommandOf<O>["params"] };
export type SyncCommand = Static<typeof SyncCommandSchema>;
