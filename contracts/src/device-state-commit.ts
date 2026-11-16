import { Type } from "@sinclair/typebox";
import type { Static, TProperties } from "@sinclair/typebox";
import { EntityKind, NonNegativeInteger, PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { DeviceResource, PumpSchema, RequestId } from "./device.js";
import { M1ArmResultSchema, M1DeviceObservationSchema, M1CapabilityPayloadSchema, M1CapabilityResultSchema, M1IdleHaltPayloadSchema, M1IdleHaltResultSchema, M1ValvePayloadSchema, M1ValveResultSchema, M1PumpResultSchema, M1PlatformStateResultSchema, M1XyResultSchema, M1ZResultSchema, M1RackResultSchema } from "./device-observation.js";
import { Effect, EvidenceBasis, MotionMode, StopState, TerminalCode } from "./device-results.js";
import { ObservationKind } from "./journal.js";
import { CorrelationSchema, FactIdentitySchema, JournalEventType, createJournalRecordSchema } from "./journal-schema.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";

export enum DeviceStateOperation { Observe = "observe", ConfirmPumpStop = "confirm_pump_stop" }
const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const positionResource = Type.Union([PumpSchema, Type.Literal(DeviceResource.X), Type.Literal(DeviceResource.Y), Type.Literal(DeviceResource.Z), Type.Literal(DeviceResource.Rack)]);
const motionResource = Type.Union([positionResource, Type.Literal(DeviceResource.Platform)]);
const capabilityResource = Type.Union([motionResource, Type.Literal(DeviceResource.Valve), Type.Literal(DeviceResource.ParSyringeWater)]);
const capabilityObservation = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...M1CapabilityResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), payload: closed({ ...M1CapabilityPayloadSchema.properties, resource: capabilityResource }) }) });
const platformState = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...M1PlatformStateResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), effect: Type.Literal(Effect.None), basis: Type.Literal(EvidenceBasis.Software) }) });
export type DeviceStatePositionResource = Static<typeof positionResource>;
export type DeviceStateMotionResource = Static<typeof motionResource>;
export type DeviceStateCapabilityResource = Static<typeof capabilityResource>;
const arm = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...M1ArmResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), effect: Type.Literal(Effect.Full), basis: Type.Literal(EvidenceBasis.Software),
  payload: closed({ ...M1ArmResultSchema.properties.payload.properties, mode: Type.Literal(MotionMode.Idle) }) }) });
const idleHalt = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...M1IdleHaltResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), effect: Type.Literal(Effect.Full), basis: Type.Literal(EvidenceBasis.Board),
  payload: closed({ ...M1IdleHaltPayloadSchema.properties, mode: Type.Union([Type.Literal(MotionMode.Hold), Type.Literal(MotionMode.Fault)]),
    b1_stop_state: Type.Literal(StopState.Confirmed), b2_stop_state: Type.Literal(StopState.Confirmed) }) }) });
const valve = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...M1ValveResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), effect: Type.Literal(Effect.Full), basis: Type.Literal(EvidenceBasis.Output),
  payload: closed({ ...M1ValvePayloadSchema.properties, applied_us: NonNegativeInteger }) }) });
const syringeMotion = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...M1PumpResultSchema.properties,
  result_code: Type.Union([Type.Literal(TerminalCode.Ok), Type.Literal(TerminalCode.Unknown)]) }) });
const xyMotion = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...M1XyResultSchema.properties,
  result_code: Type.Union([Type.Literal(TerminalCode.Ok), Type.Literal(TerminalCode.Unknown)]) }) });
const zMotion = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...M1ZResultSchema.properties,
  result_code: Type.Union([Type.Literal(TerminalCode.Ok), Type.Literal(TerminalCode.Unknown)]) }) });
const rackMotion = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...M1RackResultSchema.properties,
  result_code: Type.Union([Type.Literal(TerminalCode.Ok), Type.Literal(TerminalCode.Unknown)]) }) });
export const DeviceStateObservationSchema = Type.Union([M1DeviceObservationSchema.anyOf[1],
  closed({ ...M1DeviceObservationSchema.anyOf[2].properties, resource: positionResource }), capabilityObservation, idleHalt, valve, syringeMotion, platformState, xyMotion, zMotion, rackMotion, arm]);
export const DeviceStateEvidenceSchema = closed({ event_id: Uuid,
  fact: closed({ ...FactIdentitySchema.properties, observation: DeviceStateObservationSchema }) });
export const DeviceStatePreparationSchema = closed({ device: SimulationDeviceEntitySchema, evidence: DeviceStateEvidenceSchema, commit_id: Uuid });
export const DevicePumpStopPreparationSchema = closed({ ...DeviceStatePreparationSchema.properties, evidence: closed({ event_id: Uuid,
  fact: closed({ ...FactIdentitySchema.properties, observation: idleHalt }) }) });
const observedPayload = closed({ operation: Type.Literal(DeviceStateOperation.Observe), mock: Type.Literal(true),
  resource: Type.Union([Type.Literal(DeviceResource.System), capabilityResource]), service_instance_id: Uuid, communication_generation: Uuid });
const pumpStopPayload = closed({ ...observedPayload.properties, operation: Type.Literal(DeviceStateOperation.ConfirmPumpStop), resource: Type.Literal(DeviceResource.System) });
export const DeviceStatePayloadSchema = Type.Union([observedPayload, pumpStopPayload]);
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([Uuid]), settlement_keys: Type.Array(Type.String(), { maxItems: 0 }),
  changes: Type.Tuple([closed({ entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid,
    expected_version: PositiveInteger, replacement: SimulationDeviceEntitySchema })]) };
const correlation = closed({ ...CorrelationSchema.properties, operation_id: Uuid, communication_generation: Uuid, pico_request_id: RequestId });
export const DeviceStateCommitSchema = closed({ event_type: Type.Literal(JournalEventType.DeviceStateCommitted),
  correlation, ...fields, payload: DeviceStatePayloadSchema });
const observedRecordPayload = closed({ ...observedPayload.properties, ...fields });
const envelope = createJournalRecordSchema(JournalEventType.DeviceStateCommitted, observedRecordPayload);
export const DeviceStateRecordSchema = closed({ ...envelope.properties, correlation,
  payload: Type.Union([observedRecordPayload, closed({ ...pumpStopPayload.properties, ...fields })]) });
export type DeviceStateCommit = DeepReadonly<Static<typeof DeviceStateCommitSchema>>;
export type DeviceStateEvidence = DeepReadonly<Static<typeof DeviceStateEvidenceSchema>>;
export type DevicePumpStopPreparation = DeepReadonly<Static<typeof DevicePumpStopPreparationSchema>>;
export type DeviceStatePreparation = DeepReadonly<Static<typeof DeviceStatePreparationSchema>>;
export type DeviceStateObservation = DeepReadonly<Static<typeof DeviceStateObservationSchema>>;
