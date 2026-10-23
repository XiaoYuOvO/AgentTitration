import { Type } from "@sinclair/typebox";
import type { Static, TObject, TProperties } from "@sinclair/typebox";
import { DecimalInteger, NonNegativeInteger, PositiveInteger, Purpose, SchemaVersion, Sha256, Timestamp, Uuid } from "./common.js";
import { NativeCommandSchema, RequestId, StateResourceSchema } from "./device.js";

export const CorrelationSchema = Type.Object({
  purpose: Type.Optional(Purpose),
  session_id: Type.Optional(Uuid), request_id: Type.Optional(Uuid), task_id: Type.Optional(Uuid),
  action_id: Type.Optional(Uuid), unit_id: Type.Optional(Uuid), operation_id: Type.Optional(Uuid),
  member_index: Type.Optional(NonNegativeInteger), logical_operation_id: Type.Optional(Uuid),
  vision_session_id: Type.Optional(Uuid), pump_run_id: Type.Optional(Uuid),
  communication_generation: Type.Optional(Uuid), pico_request_id: Type.Optional(RequestId),
}, { additionalProperties: false });
export type CorrelationData = Static<typeof CorrelationSchema>;

export const FactIdentitySchema = Type.Object({
  fact_key: Type.String({ minLength: 1, maxLength: 256 }), operation_id: Uuid,
  originating_service_instance_id: Uuid, originating_communication_generation: Uuid,
  observed_communication_generation: Uuid,
  pico_request_id: RequestId, observed_at: Timestamp, evidence_id: Uuid,
}, { additionalProperties: false });

const memberIdentity = {
  member_index: NonNegativeInteger,
  origin: Type.Union([Type.Literal("task"), Type.Literal("external")]),
};
const noDestination = Type.Object({ kind: Type.Literal("none") }, { additionalProperties: false });
export const MemberEffectSchema = Type.Union([
  Type.Object({
    ...memberIdentity, kind: Type.Literal("none"), source_id: Type.Null(), batch_id: Type.Null(),
    calibration_id: Type.Null(), calibration_version: Type.Null(), requested_steps: Type.Literal("0"),
    destination: noDestination, liquid_path_effect: Type.Literal("preserve"),
  }, { additionalProperties: false }),
  Type.Object({
    ...memberIdentity,
    kind: Type.Union((["aspirate", "dispense", "transfer", "valve", "position", "reference"] as const).map((value) => Type.Literal(value))),
    source_id: Type.Union([Uuid, Type.Null()]), batch_id: Type.Union([Uuid, Type.Null()]),
    calibration_id: Type.Union([Uuid, Type.Null()]), calibration_version: Type.Union([PositiveInteger, Type.Null()]),
    requested_steps: DecimalInteger,
    destination: Type.Union([
      noDestination,
      Type.Object({ kind: Type.Literal("syringe") }, { additionalProperties: false }),
      Type.Object({ kind: Type.Literal("target"), tube_id: NonNegativeInteger }, { additionalProperties: false }),
      Type.Object({ kind: Type.Literal("waste"), waste_id: Uuid }, { additionalProperties: false }),
      Type.Object({ kind: Type.Literal("fixed"), source_id: Uuid }, { additionalProperties: false }),
    ]),
    liquid_path_effect: Type.Union([Type.Literal("preserve"), Type.Literal("update"), Type.Literal("invalidate")]),
  }, { additionalProperties: false }),
]);
export const SendIntentPayloadSchema = Type.Object({
  operation_id: Uuid, unit_id: Type.Union([Uuid, Type.Null()]), command: NativeCommandSchema,
  communication_generation: Uuid, pico_request_id: RequestId,
  frame: Type.String({ minLength: 1 }), resources: Type.Array(StateResourceSchema),
  member_effects: Type.Array(MemberEffectSchema),
  snapshot_refs: Type.Object({ config_hash: Sha256, layout_hash: Sha256, calibration_hash: Sha256 }, { additionalProperties: false }),
  reservation_commit_ids: Type.Array(Uuid), target_operation_id: Type.Union([Uuid, Type.Null()]),
}, { additionalProperties: false });

export const JournalEventTypes = [
  "simulation_initialized", "task_accepted", "task_control_committed", "send_intent", "protocol_registered", "device_observation",
  "effect_committed", "vision_context_committed", "vision_conclusion_committed", "budget_revision_committed",
  "lab_data_committed", "lab_export_committed", "vision_project_committed", "vision_result_committed",
  "reconciliation_committed", "recovery_committed", "tail_isolated", "baseline_published",
  "retention_committed", "migration_committed",
] as const;
export type JournalEventType = typeof JournalEventTypes[number];

export function createJournalRecordSchema<const E extends JournalEventType, P extends TProperties>(event_type: E, payload: TObject<P>) {
  if (payload.additionalProperties !== false) throw new Error("事件 payload 必须关闭额外字段。");
  return Type.Object({
    schema_version: SchemaVersion, record_seq: PositiveInteger, event_id: Uuid,
    event_type: Type.Literal(event_type), recorded_at: Timestamp,
    service_instance_id: Uuid, segment_id: Uuid, correlation: CorrelationSchema, payload,
    prev_record_hash: Sha256, record_hash: Sha256,
  }, { additionalProperties: false });
}
export const RegisteredRecordSchema = createJournalRecordSchema("protocol_registered", FactIdentitySchema);
export const SendIntentRecordSchema = createJournalRecordSchema("send_intent", SendIntentPayloadSchema);
