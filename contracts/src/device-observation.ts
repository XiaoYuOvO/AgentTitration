import { Type } from "@sinclair/typebox";
import type { TProperties, TSchema } from "@sinclair/typebox";
import { NonNegativeInteger } from "./common.js";
import { BoardSchema, Identifier, NativeCommandSchema, ProtocolVersion, ReferenceResourceSchema, Steps } from "./device.js";
import type { NativeOperation } from "./device.js";
import { CorrelationSchema, FactIdentitySchema, SendIntentPayloadSchema, createJournalRecordSchema } from "./journal-schema.js";

const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const enumeration = <const V extends readonly string[]>(values: V) => Type.Union(values.map((value) => Type.Literal(value)));
const nullable = <S extends TSchema>(schema: S) => Type.Union([schema, Type.Null()]);
const mode = enumeration(["UNARMED", "IDLE", "RUNNING", "ABORTING", "HALTING", "HOLD", "FAULT"]);
const reference = enumeration(["NONE", "HOME", "MANUAL", "UNKNOWN"]);
const ordinary = enumeration(["HOME", "MXY", "MZ", "PMOVE", "CMOVE", "RMOVE", "VALVE", "PAR", "NONE"]);
const id = Type.Integer({ minimum: 0, maximum: 2_147_483_647 });
const head = { reason: Identifier, effect: enumeration(["N", "F", "P", "U"]), basis: enumeration(["SW", "BOARD", "OPERATOR", "OUTPUT", "UNKNOWN"]) };
const system = closed({
  state_version: ProtocolVersion, mode, armed: Type.Boolean(), comm_state: enumeration(["UNSYNCED", "SYNCED"]),
  last_received_id: id, active_id: id, active_operation: ordinary, active_count: NonNegativeInteger, last_terminal_id: id,
  active_control_id: id, active_control_operation: enumeration(["ABORT", "HALT", "NONE"]),
  heartbeat_remaining_ms: NonNegativeInteger, fault_code: Identifier,
});
const resource = closed({
  state_version: ProtocolVersion, resource_version: ProtocolVersion, ref_kind: reference,
  estimated_steps: nullable(Steps), board_steps: nullable(Steps), board_source: enumeration(["COMMAND", "ENCODER", "UNKNOWN"]),
  output_us: nullable(NonNegativeInteger), busy: Type.Boolean(), age_ms: NonNegativeInteger, fault_code: Identifier,
});
const platform = closed({ state_version: ProtocolVersion, platform_version: ProtocolVersion,
  x_ref: reference, x_est: nullable(Steps), y_ref: reference, y_est: nullable(Steps), z_ref: reference, z_est: nullable(Steps), z_safe: Type.Boolean() });
function terminal<const O extends NativeOperation, P extends TSchema>(operation: O, payload: P) {
  return closed({ operation: Type.Literal(operation), result_code: enumeration(["OK", "FAILED", "HALTED", "ABORTED", "UNKNOWN"]), ...head, payload });
}
const terminalResult = Type.Union([
  closed({ operation: Type.Union(NativeCommandSchema.anyOf.map((command) => command.properties.operation)),
    result_code: Type.Literal("REJECTED"), reason: Identifier, effect: Type.Literal("N"), basis: Type.Literal("SW") }),
  terminal("PMOVE", closed({ resource_version: ProtocolVersion, requested_steps: Steps, sent_steps: nullable(Steps), board_delta: nullable(Steps) })),
  terminal("PING", closed({ state_version: ProtocolVersion, heartbeat_remaining_ms: NonNegativeInteger })),
  terminal("STATE", Type.Union([system, resource, platform])),
  terminal("REF", closed({ resource_version: ProtocolVersion, ref_kind: reference, reference_steps: nullable(Steps) })),
  terminal("ARM", closed({ state_version: ProtocolVersion, mode })),
  terminal("DISARM", closed({ state_version: ProtocolVersion, mode })),
  terminal("ENABLE", closed({ state_version: ProtocolVersion, board: BoardSchema, enable_status: enumeration(["CONFIRMED", "UNKNOWN"]) })),
]);
export const M1DeviceObservationSchema = Type.Union([
  closed({ kind: Type.Literal("terminal"), result: terminalResult }),
  closed({ kind: Type.Literal("system_state"), state: system }),
  closed({ kind: Type.Literal("resource_state"), resource: Type.Union([ReferenceResourceSchema, Type.Literal("VALVE")]), state: resource }),
  closed({ kind: Type.Literal("transport"), phase: enumeration(["write_started", "write_completed", "write_fault"]), code: nullable(Type.String()) }),
]);
export const M1DeviceObservationRecordSchema = createJournalRecordSchema("device_observation",
  closed({ ...FactIdentitySchema.properties, observation: M1DeviceObservationSchema }));
export const M1FactDraftSchema = Type.Union([
  closed({ event_type: Type.Literal("send_intent"), correlation: CorrelationSchema, payload: SendIntentPayloadSchema }),
  closed({ event_type: Type.Literal("protocol_registered"), correlation: CorrelationSchema, payload: FactIdentitySchema }),
  closed({ event_type: Type.Literal("device_observation"), correlation: CorrelationSchema, payload: M1DeviceObservationRecordSchema.properties.payload }),
]);
