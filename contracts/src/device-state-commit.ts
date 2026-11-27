import { Type } from "@sinclair/typebox";
import type { Static, TProperties } from "@sinclair/typebox";
import { EntityKind, NonNegativeInteger, PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { DeviceResource, PumpSchema, RequestId } from "./device.js";
import { ProbeResultSchema, EnableResultSchema, DisarmResultSchema, HomeResultSchema, ReferenceResultSchema, ArmResultSchema, DeviceObservationSchema, CapabilityPayloadSchema, CapabilityResultSchema, IdleHaltPayloadSchema, IdleHaltResultSchema, ValvePayloadSchema, ValveResultSchema, PumpResultSchema, PlatformStateResultSchema, XyResultSchema, ZResultSchema, RackResultSchema } from "./device-observation.js";
import { Effect, EnableStatus, ReferenceKind, EvidenceBasis, MotionMode, StopState, TerminalCode } from "./device-results.js";
import { ObservationKind } from "./journal.js";
import { CorrelationSchema, FactIdentitySchema, JournalEventType, createJournalRecordSchema } from "./journal-schema.js";
import { SimulationDeviceEntitySchema, type SimulationDeviceEntity } from "./simulation-device.js";

export enum DeviceStateOperation { Observe = "observe", ConfirmPumpStop = "confirm_pump_stop", Reconnect = "reconnect", ReconciliationConnect = "reconciliation_connect" }
const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const positionResource = Type.Union([PumpSchema, Type.Literal(DeviceResource.X), Type.Literal(DeviceResource.Y), Type.Literal(DeviceResource.Z), Type.Literal(DeviceResource.Rack), Type.Literal(DeviceResource.Camera)]);
const motionResource = Type.Union([positionResource, Type.Literal(DeviceResource.Platform)]);
const capabilityResource = Type.Union([motionResource, Type.Literal(DeviceResource.Valve), Type.Literal(DeviceResource.ParSyringeWater), Type.Literal(DeviceResource.ParMoveWater)]);
const capabilityObservation = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...CapabilityResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), payload: closed({ ...CapabilityPayloadSchema.properties, resource: capabilityResource }) }) });
const platformState = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...PlatformStateResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), effect: Type.Literal(Effect.None), basis: Type.Literal(EvidenceBasis.Software) }) });
export type DeviceStatePositionResource = Static<typeof positionResource>;
export type DeviceStateMotionResource = Static<typeof motionResource>;
export type DeviceStateCapabilityResource = Static<typeof capabilityResource>;
const syringeReference = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...ReferenceResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), effect: Type.Literal(Effect.Full), basis: Type.Literal(EvidenceBasis.Operator),
  payload: closed({ ...ReferenceResultSchema.properties.payload.properties, ref_kind: Type.Literal(ReferenceKind.Manual), reference_steps: Type.Integer() }) }) });
const enable = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...EnableResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), effect: Type.Literal(Effect.Full), payload: closed({ ...EnableResultSchema.properties.payload.properties,
    enable_status: Type.Literal(EnableStatus.Confirmed) }) }) });
const disarm = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...DisarmResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), effect: Type.Literal(Effect.Full), basis: Type.Literal(EvidenceBasis.Software),
  payload: closed({ ...DisarmResultSchema.properties.payload.properties, mode: Type.Literal(MotionMode.Unarmed) }) }) });
const home = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...HomeResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), effect: Type.Literal(Effect.Full), payload: closed({ ...HomeResultSchema.properties.payload.properties,
    z_ref: Type.Literal(ReferenceKind.Home), z_est: Type.Literal(0) }) }) });
const arm = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...ArmResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), effect: Type.Literal(Effect.Full), basis: Type.Literal(EvidenceBasis.Software),
  payload: closed({ ...ArmResultSchema.properties.payload.properties, mode: Type.Literal(MotionMode.Idle) }) }) });
export const ConfirmedIdleHaltSchema = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...IdleHaltResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), effect: Type.Literal(Effect.Full), basis: Type.Literal(EvidenceBasis.Board),
  payload: closed({ ...IdleHaltPayloadSchema.properties, mode: Type.Union([Type.Literal(MotionMode.Hold), Type.Literal(MotionMode.Fault)]),
    b1_stop_state: Type.Literal(StopState.Confirmed), b2_stop_state: Type.Literal(StopState.Confirmed) }) }) });
const valve = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...ValveResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), effect: Type.Literal(Effect.Full), basis: Type.Literal(EvidenceBasis.Output),
  payload: closed({ ...ValvePayloadSchema.properties, applied_us: NonNegativeInteger }) }) });
const syringeMotion = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...PumpResultSchema.properties,
  result_code: Type.Union([Type.Literal(TerminalCode.Ok), Type.Literal(TerminalCode.Unknown)]) }) });
const xyMotion = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...XyResultSchema.properties,
  result_code: Type.Union([Type.Literal(TerminalCode.Ok), Type.Literal(TerminalCode.Unknown)]) }) });
const zMotion = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...ZResultSchema.properties,
  result_code: Type.Union([Type.Literal(TerminalCode.Ok), Type.Literal(TerminalCode.Unknown)]) }) });
const rackMotion = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...RackResultSchema.properties,
  result_code: Type.Union([Type.Literal(TerminalCode.Ok), Type.Literal(TerminalCode.Unknown)]) }) });
export const DeviceStateObservationSchema = Type.Union([DeviceObservationSchema.anyOf[1],
  closed({ ...DeviceObservationSchema.anyOf[2].properties, resource: Type.Union([positionResource, Type.Literal(DeviceResource.Valve)]) }), closed({ kind: Type.Literal(ObservationKind.Terminal), result: ProbeResultSchema }), capabilityObservation, ConfirmedIdleHaltSchema, valve, syringeMotion, platformState, xyMotion, zMotion, rackMotion, arm, syringeReference, enable, disarm, home]);
export const DeviceStateEvidenceSchema = closed({ event_id: Uuid,
  fact: closed({ ...FactIdentitySchema.properties, observation: DeviceStateObservationSchema }) });
const observedPayload = closed({ operation: Type.Literal(DeviceStateOperation.Observe), mock: Type.Boolean(),
  resource: Type.Union([Type.Literal(DeviceResource.System), capabilityResource]), service_instance_id: Uuid, communication_generation: Uuid });
const pumpStopPayload = closed({ ...observedPayload.properties, operation: Type.Literal(DeviceStateOperation.ConfirmPumpStop), resource: Type.Literal(DeviceResource.System) });
const reconnectPayload = closed({ ...observedPayload.properties, operation: Type.Union([Type.Literal(DeviceStateOperation.Reconnect), Type.Literal(DeviceStateOperation.ReconciliationConnect)]),
  resource: Type.Literal(DeviceResource.System), mock: Type.Literal(false) });
export const DeviceStatePayloadSchema = Type.Union([observedPayload, pumpStopPayload, reconnectPayload]);
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([Uuid]), settlement_keys: Type.Array(Type.String(), { maxItems: 0 }),
  changes: Type.Tuple([closed({ entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid,
    expected_version: PositiveInteger, replacement: SimulationDeviceEntitySchema })]) };
const correlation = closed({ ...CorrelationSchema.properties, operation_id: Uuid, communication_generation: Uuid, pico_request_id: RequestId });
export const DeviceStateDraftSchema = closed({ event_type: Type.Literal(JournalEventType.DeviceStateCommitted),
  correlation, ...fields, payload: DeviceStatePayloadSchema });
const observedRecordPayload = closed({ ...observedPayload.properties, ...fields });
const envelope = createJournalRecordSchema(JournalEventType.DeviceStateCommitted, observedRecordPayload);
export const DeviceStateRecordSchema = closed({ ...envelope.properties, correlation,
  payload: Type.Union([observedRecordPayload, closed({ ...pumpStopPayload.properties, ...fields }), closed({ ...reconnectPayload.properties, ...fields })]) });
export type DeviceStateDraft = DeepReadonly<Static<typeof DeviceStateDraftSchema>>;
export type DeviceStateEvidence = DeepReadonly<Static<typeof DeviceStateEvidenceSchema>>;
export type DeviceStatePreparation = Readonly<{ device: SimulationDeviceEntity; evidence: DeviceStateEvidence; commit_id: string }>;
export type DeviceStateObservation = DeepReadonly<Static<typeof DeviceStateObservationSchema>>;
