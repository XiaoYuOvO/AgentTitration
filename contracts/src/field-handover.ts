import { Type, type Static } from "@sinclair/typebox";
import { EntityKind, NonNegativeInteger, PositiveInteger, Sha256, Timestamp, Uuid, type DeepReadonly } from "./common.js";
import { Steps } from "./device.js";
import { JournalEventType, createJournalRecordSchema } from "./journal-schema.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";

export const FieldHandoverSchema = Type.Object({
  declaration_id: Uuid, observed_at: Timestamp, operator: Type.String({ minLength: 1, maxLength: 256 }),
  instance_id: Type.String({ minLength: 1 }), snapshot_hash: Sha256, profile_version: PositiveInteger,
  last_received_id: PositiveInteger, syringe_empty: Type.Literal(true), syringe_version: PositiveInteger,
  syringe_counter: Type.Integer(), valve_version: PositiveInteger, outlet_us: Type.Integer({ minimum: 500, maximum: 2500 }),
  platform: Type.Optional(Type.Object({
    version: PositiveInteger, x_version: PositiveInteger, y_version: PositiveInteger, z_version: PositiveInteger,
    z_counter: NonNegativeInteger,
  }, { additionalProperties: false })),
}, { additionalProperties: false });
export type FieldHandover = Static<typeof FieldHandoverSchema>;
const payload = { initial_snapshot_hash: Sha256, empty_position: Steps, lower_confirmation: Type.Optional(Uuid), declaration: FieldHandoverSchema, device_id: Uuid, service_instance_id: Uuid, communication_generation: Uuid };
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([Uuid]), settlement_keys: Type.Tuple([]), changes: Type.Tuple([
  Type.Object({ entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid, expected_version: NonNegativeInteger, replacement: SimulationDeviceEntitySchema }, { additionalProperties: false }),
]) };
const correlation = Type.Object({ operation_id: Uuid, communication_generation: Uuid }, { additionalProperties: false });
export const FieldHandoverDraftSchema = Type.Object({ event_type: Type.Literal(JournalEventType.FieldHandover), correlation,
  ...fields, payload: Type.Object(payload, { additionalProperties: false }) }, { additionalProperties: false });
const envelope = createJournalRecordSchema(JournalEventType.FieldHandover, Type.Object({ ...payload, ...fields }, { additionalProperties: false }));
export const FieldHandoverRecordSchema = Type.Object({ ...envelope.properties, correlation }, { additionalProperties: false });
export type FieldHandoverDraft = DeepReadonly<Static<typeof FieldHandoverDraftSchema>>;
