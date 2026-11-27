export enum NativeOperation {
  Ping = "PING",
  Capabilities = "CAPS",
  State = "STATE",
  Result = "RESULT",
  Arm = "ARM",
  Disarm = "DISARM",
  Reference = "REF",
  Recover = "RECOVER",
  Halt = "HALT",
  Abort = "ABORT",
  Probe = "PROBE",
  Enable = "ENABLE",
  Home = "HOME",
  MoveXy = "MXY",
  MoveZ = "MZ",
  PumpMove = "PMOVE",
  CameraMove = "CMOVE",
  RackMove = "RMOVE",
  Valve = "VALVE",
  Parallel = "PAR",
}
export enum SyncOperation {
  Sync = "SYNC",
}
export enum DeviceResource {
  X = "X",
  Y = "Y",
  Z = "Z",
  Syringe = "SYRINGE",
  Water = "WATER",
  Uv = "UV",
  Camera = "CAMERA",
  Rack = "RACK",
  System = "SYSTEM",
  Platform = "PLATFORM",
  Valve = "VALVE",
  ParMoveWater = "PAR_MOVE_WATER",
  ParSyringeWater = "PAR_SYRINGE_WATER",
}
import { Type } from "@sinclair/typebox";
import type { Static, TProperties } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger } from "./common.js";
import type { DeepReadonly } from "./common.js";

export const ProtocolVersion = Type.Integer({ minimum: 1, maximum: 2_147_483_647 });
export const RequestId = ProtocolVersion;
export const Steps = Type.Integer({ minimum: -2_147_483_648, maximum: 2_147_483_647 });
export const HomeSearchGeometrySchema = Type.Object({ search_steps: Steps, park_steps: NonNegativeInteger, margin_steps: NonNegativeInteger }, { additionalProperties: false });
export enum Board {
  B1 = "B1",
  B2 = "B2",
}
export const BoardSchema = Type.Enum(Board);
export const PumpSchema = Type.Union([Type.Literal(DeviceResource.Syringe), Type.Literal(DeviceResource.Water), Type.Literal(DeviceResource.Uv)]);
export const ReferenceResourceSchema = Type.Union([
  Type.Literal(DeviceResource.X), Type.Literal(DeviceResource.Y), Type.Literal(DeviceResource.Z),
  Type.Literal(DeviceResource.Syringe), Type.Literal(DeviceResource.Water), Type.Literal(DeviceResource.Uv),
  Type.Literal(DeviceResource.Camera), Type.Literal(DeviceResource.Rack),
]);
export const StateResourceSchema = Type.Union([
  ReferenceResourceSchema, Type.Literal(DeviceResource.System), Type.Literal(DeviceResource.Platform), Type.Literal(DeviceResource.Valve),
]);
export const CapabilityResourceSchema = Type.Union([
  ReferenceResourceSchema, Type.Literal(DeviceResource.Platform), Type.Literal(DeviceResource.Valve),
  Type.Literal(DeviceResource.ParMoveWater), Type.Literal(DeviceResource.ParSyringeWater),
]);
export const Identifier = Type.String({ pattern: "^[A-Za-z0-9._-]+(?![\\s\\S])", minLength: 1, maxLength: 256 });

function command<const O extends string, P extends TProperties>(operation: O, params: P) {
  return Type.Object(
    { operation: Type.Literal(operation), params: Type.Object(params, { additionalProperties: false }) },
    { additionalProperties: false },
  );
}

export const MAX_MOTOR_SPEED = 7200;
export const MIN_RUNNING_SPEED = 36;
export const MotorSpeedSchema = Type.Integer({ minimum: 0, maximum: MAX_MOTOR_SPEED });

const pumpFields = {
  pump: PumpSchema,
  delta_steps: Steps,
  speed_raw: MotorSpeedSchema,
  pump_version: ProtocolVersion,
  valve_version: Type.Integer({ minimum: 0, maximum: 2_147_483_647 }),
  timeout_ms: PositiveInteger,
};
export const PumpMoveSchema = Type.Object({ operation: Type.Literal(NativeOperation.PumpMove),
  params: Type.Object({ ...pumpFields, relative: Type.Optional(Type.Literal(1)) }, { additionalProperties: false,
    if: { properties: { relative: { const: 1 } }, required: ["relative"] },
    then: { properties: { pump: { const: DeviceResource.Syringe } } } }),
}, { additionalProperties: false });
export const MoveXySchema = command(NativeOperation.MoveXy, {
  dx: Steps, dy: Steps, sx: MotorSpeedSchema, sy: MotorSpeedSchema,
  platform_version: ProtocolVersion, timeout_ms: PositiveInteger, z_max_steps: Type.Optional(NonNegativeInteger),
});
export const HaltSchema = Type.Object(
  {
    operation: Type.Literal(NativeOperation.Halt),
    params: Type.Union([
      Type.Object({ target_id: RequestId, state_version: Type.Literal(0) }, { additionalProperties: false }),
      Type.Object({ target_id: Type.Literal(0), state_version: ProtocolVersion }, { additionalProperties: false }),
    ]),
  },
  { additionalProperties: false },
);
export const ParallelSchema = command(NativeOperation.Parallel, {
  count: Type.Literal(2),
  members: Type.Union([
    Type.Tuple([MoveXySchema, command(NativeOperation.PumpMove, { ...pumpFields, pump: Type.Literal(DeviceResource.Water) })]),
    Type.Tuple([
      command(NativeOperation.PumpMove, { ...pumpFields, pump: Type.Literal(DeviceResource.Syringe) }),
      command(NativeOperation.PumpMove, { ...pumpFields, pump: Type.Literal(DeviceResource.Water) }),
    ]),
  ]),
});
export const NativeCommandSchema = Type.Union([
  command(NativeOperation.Ping, {}),
  command(NativeOperation.Capabilities, { page: NonNegativeInteger }),
  command(NativeOperation.State, { resource: StateResourceSchema }),
  command(NativeOperation.Result, { target_id: RequestId }),
  command(NativeOperation.Arm, { state_version: ProtocolVersion, profile_version: ProtocolVersion }),
  command(NativeOperation.Disarm, { state_version: ProtocolVersion }),
  command(NativeOperation.Reference, { resource: ReferenceResourceSchema, position_steps: Steps, resource_version: ProtocolVersion }),
  command(NativeOperation.Recover, { state_version: ProtocolVersion, profile_version: ProtocolVersion }),
  HaltSchema,
  command(NativeOperation.Abort, { target_id: RequestId }),
  command(NativeOperation.Probe, { board: BoardSchema, timeout_ms: PositiveInteger }),
  command(NativeOperation.Enable, { board: BoardSchema }),
  command(NativeOperation.Home, { group: Identifier, speed_raw: MotorSpeedSchema, timeout_ms: PositiveInteger, z_max_steps: Type.Optional(NonNegativeInteger) }),
  MoveXySchema,
  command(NativeOperation.MoveZ, { dz: Steps, speed_raw: MotorSpeedSchema, z_version: ProtocolVersion, timeout_ms: PositiveInteger }),
  PumpMoveSchema,
  command(NativeOperation.CameraMove, { delta_steps: Steps, speed_raw: MotorSpeedSchema, camera_version: ProtocolVersion, timeout_ms: PositiveInteger }),
  command(NativeOperation.RackMove, { delta_steps: Steps, speed_raw: MotorSpeedSchema, rack_version: ProtocolVersion, timeout_ms: PositiveInteger }),
  command(NativeOperation.Valve, { pulse_width_us: NonNegativeInteger, settle_ms: NonNegativeInteger, valve_version: ProtocolVersion }),
  ParallelSchema,
]);
export const SyncCommandSchema = command(SyncOperation.Sync, {
  challenge: Type.String({ pattern: "^[0-9a-f]{32}$", minLength: 32, maxLength: 32 }),
});


export type Pump = Static<typeof PumpSchema>;
export type StateResource = Static<typeof StateResourceSchema>;
export type ReferenceResource = Static<typeof ReferenceResourceSchema>;
export type CapabilityResource = Static<typeof CapabilityResourceSchema>;
export type NativeCommandDescription = DeepReadonly<Static<typeof NativeCommandSchema>>;

export type NativeCommandOf<O extends NativeOperation> = Extract<NativeCommandDescription, { operation: O }>;
export type NativeParamsMap = { [O in NativeOperation]: NativeCommandOf<O>["params"] };
export type SyncCommand = Static<typeof SyncCommandSchema>;
