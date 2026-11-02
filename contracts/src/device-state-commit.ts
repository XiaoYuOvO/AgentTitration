import { Type } from "@sinclair/typebox";
import type { Static, TProperties } from "@sinclair/typebox";
import { EntityKind, PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { DeviceResource, RequestId } from "./device.js";
import { M1DeviceObservationSchema, M1CapabilityPayloadSchema, M1CapabilityResultSchema } from "./device-observation.js";
import { TerminalCode } from "./device-results.js";
import { ObservationKind } from "./journal.js";
import { CorrelationSchema, FactIdentitySchema, JournalEventType, createJournalRecordSchema } from "./journal-schema.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";

export enum DeviceStateOperation { Observe = "observe" }
const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const uvCapability = closed({ kind: Type.Literal(ObservationKind.Terminal), result: closed({ ...M1CapabilityResultSchema.properties,
  result_code: Type.Literal(TerminalCode.Ok), payload: closed({ ...M1CapabilityPayloadSchema.properties, resource: Type.Literal(DeviceResource.Uv) }) }) });
export const DeviceStateObservationSchema = Type.Union([M1DeviceObservationSchema.anyOf[1],
  closed({ ...M1DeviceObservationSchema.anyOf[2].properties, resource: Type.Literal(DeviceResource.Uv) }), uvCapability]);
export const DeviceStateEvidenceSchema = closed({ event_id: Uuid,
  fact: closed({ ...FactIdentitySchema.properties, observation: DeviceStateObservationSchema }) });
export const DeviceStatePreparationSchema = closed({ device: SimulationDeviceEntitySchema, evidence: DeviceStateEvidenceSchema, commit_id: Uuid });
export const DeviceStatePayloadSchema = closed({ operation: Type.Literal(DeviceStateOperation.Observe), mock: Type.Literal(true),
  resource: Type.Union([Type.Literal(DeviceResource.System), Type.Literal(DeviceResource.Uv)]), service_instance_id: Uuid, communication_generation: Uuid });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([Uuid]), settlement_keys: Type.Array(Type.String(), { maxItems: 0 }),
  changes: Type.Tuple([closed({ entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid,
    expected_version: PositiveInteger, replacement: SimulationDeviceEntitySchema })]) };
const correlation = closed({ ...CorrelationSchema.properties, operation_id: Uuid, communication_generation: Uuid, pico_request_id: RequestId });
export const DeviceStateCommitSchema = closed({ event_type: Type.Literal(JournalEventType.DeviceStateCommitted),
  correlation, ...fields, payload: DeviceStatePayloadSchema });
const envelope = createJournalRecordSchema(JournalEventType.DeviceStateCommitted, closed({ ...DeviceStatePayloadSchema.properties, ...fields }));
export const DeviceStateRecordSchema = closed({ ...envelope.properties, correlation });
export type DeviceStateCommit = DeepReadonly<Static<typeof DeviceStateCommitSchema>>;
export type DeviceStateEvidence = DeepReadonly<Static<typeof DeviceStateEvidenceSchema>>;
export type DeviceStatePreparation = DeepReadonly<Static<typeof DeviceStatePreparationSchema>>;
export type DeviceStateObservation = DeepReadonly<Static<typeof DeviceStateObservationSchema>>;
