export enum MemberOrigin {
  Task = "task",
  External = "external",
}
export enum MemberEffectKind {
  None = "none",
  Aspirate = "aspirate",
  Dispense = "dispense",
  Transfer = "transfer",
  Valve = "valve",
  Position = "position",
  Reference = "reference",
}
export enum EffectDestinationKind {
  None = "none",
  Syringe = "syringe",
  Target = "target",
  Waste = "waste",
  Fixed = "fixed",
}
export enum LiquidPathEffect {
  Preserve = "preserve",
  Update = "update",
  Invalidate = "invalidate",
}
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
  origin: Type.Union([Type.Literal(MemberOrigin.Task), Type.Literal(MemberOrigin.External)]),
};
const noDestination = Type.Object({ kind: Type.Literal(EffectDestinationKind.None) }, { additionalProperties: false });
export const MemberEffectSchema = Type.Union([
  Type.Object({
    ...memberIdentity, kind: Type.Literal(MemberEffectKind.None), source_id: Type.Null(), batch_id: Type.Null(),
    calibration_id: Type.Null(), calibration_version: Type.Null(), requested_steps: Type.Literal("0"),
    destination: noDestination, liquid_path_effect: Type.Literal(LiquidPathEffect.Preserve),
  }, { additionalProperties: false }),
  Type.Object({
    ...memberIdentity,
    kind: Type.Union(([MemberEffectKind.Aspirate, MemberEffectKind.Dispense, MemberEffectKind.Transfer, MemberEffectKind.Valve, MemberEffectKind.Position, MemberEffectKind.Reference] as const).map((value) => Type.Literal(value))),
    source_id: Type.Union([Uuid, Type.Null()]), batch_id: Type.Union([Uuid, Type.Null()]),
    calibration_id: Type.Union([Uuid, Type.Null()]), calibration_version: Type.Union([PositiveInteger, Type.Null()]),
    requested_steps: DecimalInteger,
    destination: Type.Union([
      noDestination,
      Type.Object({ kind: Type.Literal(EffectDestinationKind.Syringe) }, { additionalProperties: false }),
      Type.Object({ kind: Type.Literal(EffectDestinationKind.Target), tube_id: NonNegativeInteger }, { additionalProperties: false }),
      Type.Object({ kind: Type.Literal(EffectDestinationKind.Waste), waste_id: Uuid }, { additionalProperties: false }),
      Type.Object({ kind: Type.Literal(EffectDestinationKind.Fixed), source_id: Uuid }, { additionalProperties: false }),
    ]),
    liquid_path_effect: Type.Union([Type.Literal(LiquidPathEffect.Preserve), Type.Literal(LiquidPathEffect.Update), Type.Literal(LiquidPathEffect.Invalidate)]),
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

export enum JournalEventType {
  HeartbeatWindow = "heartbeat_window",
  HeartbeatFailure = "heartbeat_failure",
  CalibrationReviewed = "calibration_reviewed",
  FieldHandover = "field_handover",
  FieldInitialized = "field_initialized",
  SimulationInitialized = "simulation_initialized",
  SimulationLiquidReset = "simulation_liquid_reset",
  TaskAccepted = "task_accepted",
  TaskControlCommitted = "task_control_committed",
  SendIntent = "send_intent",
  ProtocolRegistered = "protocol_registered",
  DeviceObservation = "device_observation",
  DeviceStateCommitted = "device_state_committed",
  TaskPositionRefreshed = "task_position_refreshed",
  WaterLifecycleCommitted = "water_lifecycle_committed",
  AddLifecycleCommitted = "add_lifecycle_committed",
  DropwiseLifecycleCommitted = "dropwise_lifecycle_committed",
  TitrationLifecycleCommitted = "titration_lifecycle_committed",
  StartupLifecycleCommitted = "startup_lifecycle_committed",
  ShakeLifecycleCommitted = "shake_lifecycle_committed",
  EffectCommitted = "effect_committed",
  VisionReadyObserved = "vision_ready_observed",
  VisionContextCommitted = "vision_context_committed",
  VisionConclusionCommitted = "vision_conclusion_committed",
  BudgetRevisionCommitted = "budget_revision_committed",
  LabDataPart = "lab_data_part",
  LabDataSealed = "lab_data_sealed",
  LabDataCommitted = "lab_data_committed",
  LabDataExported = "lab_data_exported",
  LabExportCommitted = "lab_export_committed",
  VisionProjectCommitted = "vision_project_committed",
  VisionArtifactCommitted = "vision_artifact_committed",
  VisionResultCommitted = "vision_result_committed",
  ReconciliationCommitted = "reconciliation_committed",
  RecoveryCommitted = "recovery_committed",
  TailIsolated = "tail_isolated",
  SegmentPublished = "segment_published",
  BaselinePublished = "baseline_published",
  RetentionCommitted = "retention_committed",
  MigrationCommitted = "migration_committed",
}
export const JournalEventTypes = Object.values(JournalEventType);


export function createJournalRecordSchema<const E extends JournalEventType, P extends TProperties>(event_type: E, payload: TObject<P>) {
  if (payload.additionalProperties !== false) throw new Error("事件 payload 必须关闭额外字段。");
  return Type.Object({
    schema_version: SchemaVersion, record_seq: PositiveInteger, event_id: Uuid,
    event_type: Type.Literal(event_type), recorded_at: Timestamp,
    service_instance_id: Uuid, segment_id: Uuid, correlation: CorrelationSchema, payload,
    prev_record_hash: Sha256, record_hash: Sha256,
  }, { additionalProperties: false });
}
export const RegisteredRecordSchema = createJournalRecordSchema(JournalEventType.ProtocolRegistered, FactIdentitySchema);
export const SendIntentRecordSchema = createJournalRecordSchema(JournalEventType.SendIntent, SendIntentPayloadSchema);
