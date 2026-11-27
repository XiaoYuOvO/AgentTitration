import { CapabilityUnit, EnableStatus, ProbeRunState, StopState } from "./device-results.js";
import { MotionMode, OperationPhase, ReferenceKind, ResultPresence, Effect, EvidenceBasis, CommunicationState, CounterSource, TerminalCode } from "./device-results.js";
import { DeviceResource } from "./device.js";
import { HomeFaultSchema } from "./home-fault.js";
import { ObservationKind, TransportPhase } from "./journal.js";
import { JournalEventType } from "./journal-schema.js";
import { Type } from "@sinclair/typebox";
import type { TProperties, TSchema } from "@sinclair/typebox";
import { NonNegativeInteger } from "./common.js";
import { BoardSchema, CapabilityResourceSchema, HomeSearchGeometrySchema, Identifier, NativeCommandSchema, ProtocolVersion, PumpSchema, ReferenceResourceSchema, Steps } from "./device.js";
import { NativeOperation } from "./device.js";
import { CorrelationSchema, FactIdentitySchema, SendIntentPayloadSchema, createJournalRecordSchema } from "./journal-schema.js";

const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const enumeration = <const V extends readonly string[]>(values: V) => Type.Union(values.map((value: V[number]) => Type.Literal(value)));
const nullable = <S extends TSchema>(schema: S) => Type.Union([schema, Type.Null()]);
const mode = enumeration([MotionMode.Unarmed, MotionMode.Idle, MotionMode.Running, MotionMode.Aborting, MotionMode.Halting, MotionMode.Hold, MotionMode.Fault]);
const reference = enumeration([ReferenceKind.None, ReferenceKind.Home, ReferenceKind.Manual, ReferenceKind.Unknown]);
const ordinary = enumeration([NativeOperation.Home, NativeOperation.MoveXy, NativeOperation.MoveZ, NativeOperation.PumpMove, NativeOperation.CameraMove, NativeOperation.RackMove, NativeOperation.Valve, NativeOperation.Parallel, ResultPresence.None]);
const id = Type.Integer({ minimum: 0, maximum: 2_147_483_647 });
const head = { reason: Identifier, effect: enumeration([Effect.None, Effect.Full, Effect.Partial, Effect.Unknown]), basis: enumeration([EvidenceBasis.Software, EvidenceBasis.Board, EvidenceBasis.Operator, EvidenceBasis.Output, EvidenceBasis.Unknown]) };
const system = closed({
  state_version: ProtocolVersion, mode, armed: Type.Boolean(), comm_state: enumeration([CommunicationState.Unsynced, CommunicationState.Synced]),
  last_received_id: id, active_id: id, active_operation: ordinary, active_count: NonNegativeInteger, last_terminal_id: id,
  active_control_id: id, active_control_operation: enumeration([NativeOperation.Abort, NativeOperation.Halt, ResultPresence.None]),
  heartbeat_remaining_ms: NonNegativeInteger, fault_code: Identifier,
});
const resource = closed({
  state_version: ProtocolVersion, resource_version: ProtocolVersion, ref_kind: reference,
  estimated_steps: nullable(Steps), board_steps: nullable(Steps), board_source: enumeration([CounterSource.Command, CounterSource.Encoder, CounterSource.Unknown]),
  output_us: nullable(NonNegativeInteger), busy: Type.Boolean(), age_ms: NonNegativeInteger, fault_code: Identifier,
});
const platform = closed({ state_version: ProtocolVersion, platform_version: ProtocolVersion,
  x_ref: reference, x_est: nullable(Steps), y_ref: reference, y_est: nullable(Steps), z_ref: reference, z_est: nullable(Steps), z_safe: Type.Boolean(), z_stopped: Type.Optional(Type.Boolean()) });
function terminal<const O extends NativeOperation, P extends TSchema>(operation: O, payload: P) {
  return closed({ operation: Type.Literal(operation), result_code: enumeration([TerminalCode.Ok, TerminalCode.Failed, TerminalCode.Halted, TerminalCode.Aborted, TerminalCode.Unknown]), ...head, payload });
}
export const CapabilityPayloadSchema = closed({ page: NonNegativeInteger, next_page: Type.Integer({ minimum: -1, maximum: Number.MAX_SAFE_INTEGER }),
  resource: CapabilityResourceSchema, unit: Type.Enum(CapabilityUnit), can_move: Type.Boolean(), can_home: Type.Boolean(), can_abort: Type.Boolean(),
  can_halt: Type.Boolean(), can_report_executed_steps: Type.Boolean(), ref_required: Type.Boolean(), min_position: nullable(Steps), max_position: nullable(Steps),
  max_delta: nullable(NonNegativeInteger), min_speed: nullable(NonNegativeInteger), max_speed: nullable(NonNegativeInteger), verified: Type.Boolean(),
  home_search: Type.Optional(HomeSearchGeometrySchema) });
export const CapabilityResultSchema = terminal(NativeOperation.Capabilities, CapabilityPayloadSchema);
export const ReferenceResultSchema = terminal(NativeOperation.Reference, closed({ resource_version: ProtocolVersion, ref_kind: reference, reference_steps: nullable(Steps) }));
export const EnableResultSchema = terminal(NativeOperation.Enable, closed({ state_version: ProtocolVersion, board: BoardSchema, enable_status: enumeration([EnableStatus.Confirmed, EnableStatus.Unknown]) }));
export const DisarmResultSchema = terminal(NativeOperation.Disarm, closed({ state_version: ProtocolVersion, mode }));
export const HomeResultSchema = terminal(NativeOperation.Home, closed({ platform_version: ProtocolVersion, first_fault: Type.Optional(HomeFaultSchema),
  x_ref: reference, x_est: nullable(Steps), y_ref: reference, y_est: nullable(Steps), z_ref: reference, z_est: nullable(Steps) }));
export const ArmResultSchema = terminal(NativeOperation.Arm, closed({ state_version: ProtocolVersion, mode }));
export const PlatformStateResultSchema = terminal(NativeOperation.State, platform);
export const IdleHaltPayloadSchema = closed({ target_id: Type.Literal(0), state_version: ProtocolVersion, mode,
  b1_stop_state: Type.Enum(StopState), b2_stop_state: Type.Enum(StopState), target_operation: Type.Literal(ResultPresence.None),
  target_phase: Type.Literal(ResultPresence.None), target_result_code: Type.Literal(ResultPresence.None), target_data: Type.Null() });
export const IdleHaltResultSchema = closed({ ...terminal(NativeOperation.Halt, IdleHaltPayloadSchema).properties,
  result_code: enumeration([TerminalCode.Ok, TerminalCode.Failed, TerminalCode.Unknown]) });
export const ValvePayloadSchema = closed({ valve_version: ProtocolVersion, applied_us: nullable(NonNegativeInteger), settle_elapsed_ms: NonNegativeInteger });
export const ValveResultSchema = terminal(NativeOperation.Valve, ValvePayloadSchema);
const pumpPayload = closed({ resource_version: ProtocolVersion, requested_steps: Steps, sent_steps: nullable(Steps), board_delta: nullable(Steps) });
export const PumpResultSchema = terminal(NativeOperation.PumpMove, pumpPayload);
const confirmedPumpHalt = closed({ operation: Type.Literal(NativeOperation.Halt), result_code: Type.Literal(TerminalCode.Ok),
  reason: Identifier, effect: Type.Literal(Effect.Full), basis: Type.Literal(EvidenceBasis.Board),
  payload: closed({ target_id: ProtocolVersion, state_version: ProtocolVersion, mode: Type.Literal(MotionMode.Fault),
    b1_stop_state: Type.Literal(StopState.Confirmed), b2_stop_state: Type.Literal(StopState.Confirmed),
    target_operation: Type.Literal(NativeOperation.PumpMove), target_phase: Type.Literal(OperationPhase.Terminal), target_result_code: Type.Literal(TerminalCode.Unknown),
    target_data: closed({ reason: Identifier, effect: Type.Literal(Effect.Unknown), basis: Type.Literal(EvidenceBasis.Unknown),
      payload: closed({ ...pumpPayload.properties, board_delta: Type.Null() }) }) }) });
const originalFields = ["operation", "result_code"] as const;
const rejectedHead = { reason: Identifier, effect: Type.Literal(Effect.None), basis: Type.Literal(EvidenceBasis.Software) };
const abortPayload = { target_id: ProtocolVersion, state_version: ProtocolVersion, mode, pump: PumpSchema,
  resource_version: ProtocolVersion, b1_stop_state: Type.Enum(StopState), b2_stop_state: Type.Enum(StopState),
  requested_steps: Steps, target_phase: Type.Literal(OperationPhase.Terminal) };
const successfulAbort = closed({ operation: Type.Literal(NativeOperation.Abort), result_code: Type.Literal(TerminalCode.Ok), ...head,
  payload: closed({ ...abortPayload, executed_steps: Steps, target_result_code: enumeration([TerminalCode.Ok, TerminalCode.Aborted]),
    target_data: closed({ ...head, payload: closed({ ...pumpPayload.properties, board_delta: Steps }) }) }) });
const unsuccessfulAbort = closed({ operation: Type.Literal(NativeOperation.Abort), result_code: enumeration([TerminalCode.Failed, TerminalCode.Unknown]), ...head,
  payload: Type.Union([
    closed({ ...abortPayload, executed_steps: nullable(Steps), target_result_code: PumpResultSchema.properties.result_code,
      target_data: Type.Omit(PumpResultSchema, originalFields) }),
    closed({ ...abortPayload, executed_steps: nullable(Steps), target_result_code: Type.Literal(TerminalCode.Rejected), target_data: closed(rejectedHead) }),
  ]) });
export const ZResultSchema = terminal(NativeOperation.MoveZ, pumpPayload);
export const RackResultSchema = terminal(NativeOperation.RackMove, pumpPayload);
export const XyResultSchema = terminal(NativeOperation.MoveXy, closed({ platform_version: ProtocolVersion, dx_requested: Steps, dy_requested: Steps,
  dx_sent: nullable(Steps), dy_sent: nullable(Steps), xl_board_delta: nullable(Steps), xr_board_delta: nullable(Steps), y_board_delta: nullable(Steps) }));
const cameraResult = terminal(NativeOperation.CameraMove, pumpPayload);
const pumpMember = closed({ index: Type.Union([Type.Literal(0), Type.Literal(1)]), operation: Type.Literal(NativeOperation.PumpMove),
  phase: Type.Literal(OperationPhase.Terminal), result_code: enumeration([TerminalCode.Ok, TerminalCode.Failed, TerminalCode.Halted, TerminalCode.Unknown]), ...head, payload: pumpPayload });
const xyMember = closed({ ...pumpMember.properties, index: Type.Literal(0), operation: Type.Literal(NativeOperation.MoveXy), payload: XyResultSchema.properties.payload });
const parallelPayload = closed({ count: Type.Literal(2), members: Type.Tuple([
  Type.Union([closed({ ...pumpMember.properties, index: Type.Literal(0) }), xyMember]), closed({ ...pumpMember.properties, index: Type.Literal(1) }),
]) });
const parallelResult = terminal(NativeOperation.Parallel, parallelPayload);
function stoppedTargets<P extends TProperties>(stop: P) {
  function target<const O extends NativeOperation, S extends TSchema, U extends TSchema>(operation: O, payload: S, uncertain: U) {
    const common = { ...stop, target_id: ProtocolVersion, state_version: ProtocolVersion, target_operation: Type.Literal(operation),
      target_phase: Type.Literal(OperationPhase.Terminal) };
    return Type.Union([closed({ ...common, target_result_code: enumeration([TerminalCode.Halted, TerminalCode.Failed]), target_data: closed({ ...head, payload }) }),
      closed({ ...common, target_result_code: Type.Literal(TerminalCode.Unknown), target_data: closed({
        reason: Identifier, effect: Type.Literal(Effect.Unknown), basis: Type.Literal(EvidenceBasis.Unknown), payload: uncertain,
      }) })]);
  }
  const unknownMove = closed({ ...pumpPayload.properties, board_delta: Type.Null() });
  return Type.Union([
    target(NativeOperation.PumpMove, pumpPayload, unknownMove), target(NativeOperation.MoveZ, pumpPayload, unknownMove),
    target(NativeOperation.CameraMove, pumpPayload, unknownMove), target(NativeOperation.RackMove, pumpPayload, unknownMove),
    target(NativeOperation.MoveXy, XyResultSchema.properties.payload, XyResultSchema.properties.payload),
    target(NativeOperation.Home, HomeResultSchema.properties.payload, HomeResultSchema.properties.payload),
    target(NativeOperation.Valve, ValvePayloadSchema, ValvePayloadSchema), target(NativeOperation.Parallel, parallelPayload, parallelPayload),
  ]);
}
const stoppedUnit = closed({ operation: Type.Literal(NativeOperation.Halt), result_code: Type.Literal(TerminalCode.Ok),
  reason: Identifier, effect: Type.Literal(Effect.Full), basis: Type.Literal(EvidenceBasis.Board),
  payload: stoppedTargets({ mode: enumeration([MotionMode.Hold, MotionMode.Fault]), b1_stop_state: Type.Literal(StopState.Confirmed),
    b2_stop_state: Type.Literal(StopState.Confirmed) }) });
const unknownStop = closed({ operation: Type.Literal(NativeOperation.Halt), result_code: Type.Literal(TerminalCode.Unknown),
  reason: Identifier, effect: Type.Literal(Effect.Unknown), basis: Type.Literal(EvidenceBasis.Unknown),
  payload: stoppedTargets({ mode: Type.Literal(MotionMode.Fault), b1_stop_state: Type.Enum(StopState), b2_stop_state: Type.Enum(StopState) }) });
function queryTarget<const O extends NativeOperation, C extends TSchema, P extends TSchema>(target: O, resultCode: C, original_data: P) {
  return closed({ target_id: ProtocolVersion, operation: Type.Literal(target), phase: Type.Literal(OperationPhase.Terminal), result_code: resultCode, original_data });
}
const resultQuery = closed({ operation: Type.Literal(NativeOperation.Result), result_code: Type.Literal(TerminalCode.Ok),
  ...head, effect: Type.Literal(Effect.None), basis: Type.Literal(EvidenceBasis.Software),
  payload: Type.Union([
    queryTarget(NativeOperation.PumpMove, PumpResultSchema.properties.result_code, Type.Omit(PumpResultSchema, originalFields)),
    queryTarget(NativeOperation.MoveZ, ZResultSchema.properties.result_code, Type.Omit(ZResultSchema, originalFields)),
    queryTarget(NativeOperation.RackMove, RackResultSchema.properties.result_code, Type.Omit(RackResultSchema, originalFields)),
    queryTarget(NativeOperation.CameraMove, cameraResult.properties.result_code, Type.Omit(cameraResult, originalFields)),
    queryTarget(NativeOperation.MoveXy, XyResultSchema.properties.result_code, Type.Omit(XyResultSchema, originalFields)),
    queryTarget(NativeOperation.Home, HomeResultSchema.properties.result_code, Type.Omit(HomeResultSchema, originalFields)),
    queryTarget(NativeOperation.Valve, ValveResultSchema.properties.result_code, Type.Omit(ValveResultSchema, originalFields)),
    queryTarget(NativeOperation.Parallel, parallelResult.properties.result_code, Type.Omit(parallelResult, originalFields)),
    queryTarget(NativeOperation.Halt, IdleHaltResultSchema.properties.result_code, Type.Omit(IdleHaltResultSchema, originalFields)),
    queryTarget(NativeOperation.Halt, stoppedUnit.properties.result_code, Type.Omit(stoppedUnit, originalFields)),
    queryTarget(NativeOperation.Halt, unknownStop.properties.result_code, Type.Omit(unknownStop, originalFields)),
    queryTarget(NativeOperation.Halt, confirmedPumpHalt.properties.result_code, Type.Omit(confirmedPumpHalt, originalFields)),
    queryTarget(NativeOperation.Abort, successfulAbort.properties.result_code, Type.Omit(successfulAbort, originalFields)),
    queryTarget(NativeOperation.Abort, unsuccessfulAbort.properties.result_code, Type.Omit(unsuccessfulAbort, originalFields)),
    queryTarget(NativeOperation.Abort, Type.Literal(TerminalCode.Rejected), closed(rejectedHead)),
  ]) });
export const ProbeResultSchema = terminal(NativeOperation.Probe, closed({ state_version: ProtocolVersion, board: BoardSchema, run_state: Type.Enum(ProbeRunState),
    counter_source: Type.Enum(CounterSource), count0: nullable(Steps), count1: nullable(Steps), count2: nullable(Steps),
    count3: nullable(Steps), count4: nullable(Steps), driver_errors: Type.Optional(Type.Array(NonNegativeInteger, { minItems: 4, maxItems: 5 })) }));
const terminalResult = Type.Union([
  closed({ operation: Type.Union(NativeCommandSchema.anyOf.map((command) => command.properties.operation)),
    result_code: Type.Literal(TerminalCode.Rejected), ...rejectedHead }),
  PumpResultSchema, ZResultSchema, RackResultSchema, parallelResult, cameraResult,
  ValveResultSchema, XyResultSchema,
  terminal(NativeOperation.Ping, closed({ state_version: ProtocolVersion, heartbeat_remaining_ms: NonNegativeInteger })),
  CapabilityResultSchema, IdleHaltResultSchema, stoppedUnit, unknownStop, confirmedPumpHalt, successfulAbort, unsuccessfulAbort, resultQuery,
  ProbeResultSchema,
  terminal(NativeOperation.State, Type.Union([system, resource, platform])),
  ReferenceResultSchema,
  ArmResultSchema,
  DisarmResultSchema, HomeResultSchema,
  terminal(NativeOperation.Recover, closed({ state_version: ProtocolVersion, mode })),
  EnableResultSchema,
]);
export const DeviceObservationSchema = Type.Union([
  closed({ kind: Type.Literal(ObservationKind.Terminal), result: terminalResult }),
  closed({ kind: Type.Literal(ObservationKind.SystemState), state: system }),
  closed({ kind: Type.Literal(ObservationKind.ResourceState), resource: Type.Union([ReferenceResourceSchema, Type.Literal(DeviceResource.Valve)]), state: resource }),
  closed({ kind: Type.Literal(ObservationKind.Transport), phase: enumeration([TransportPhase.WriteStarted, TransportPhase.WriteCompleted, TransportPhase.WriteFault]), code: nullable(Type.String()) }),
  closed({ kind: Type.Literal(ObservationKind.Member), member: pumpMember }),
]);
export const DeviceObservationRecordSchema = createJournalRecordSchema(JournalEventType.DeviceObservation,
  closed({ ...FactIdentitySchema.properties, observation: DeviceObservationSchema }));
export const FactDraftSchema = Type.Union([
  closed({ event_type: Type.Literal(JournalEventType.SendIntent), correlation: CorrelationSchema, payload: SendIntentPayloadSchema }),
  closed({ event_type: Type.Literal(JournalEventType.ProtocolRegistered), correlation: CorrelationSchema, payload: FactIdentitySchema }),
  closed({ event_type: Type.Literal(JournalEventType.DeviceObservation), correlation: CorrelationSchema, payload: DeviceObservationRecordSchema.properties.payload }),
]);
