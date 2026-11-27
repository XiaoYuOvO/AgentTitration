import { Type, type Static, type TProperties, type TObject } from "@sinclair/typebox";
import { ClientPurpose, NonNegativeInteger, PositiveInteger, Sha256, Uuid } from "./common.js";
import { Steps } from "./device.js";
import { JournalEventType, createJournalRecordSchema } from "./journal-schema.js";

export enum DispositionAction {
  ConfirmEmptyLimit = "confirm_empty_limit", Observe = "observe", Rebuild = "rebuild",
  JogPump = "jog_pump", ConfirmTop = "confirm_top",
}
export enum RebuildStep { Z = "z", X = "x", Y = "y", Valve = "valve", Pump = "pump" }
export enum RecoveryStage {
  Observation = "observation", Confirmation = "confirmation", Rebuilding = "rebuilding",
  PumpAlignment = "pump_alignment", Complete = "complete",
}
const closed = { additionalProperties: false };
const version = { expected_device_state_version: PositiveInteger };
const original = { ...version, original_request_id: Uuid };
const observation = {
  safe_to_home: Type.Boolean(), visible_liquid: Type.String({ maxLength: 1024 }), liquid_disposition: Type.String({ maxLength: 1024 }),
};
const fields = [
  { ...version, action: Type.Literal(DispositionAction.ConfirmEmptyLimit) },
  { ...original, action: Type.Literal(DispositionAction.Observe), ...observation },
  { ...original, action: Type.Literal(DispositionAction.Rebuild) },
  { ...original, action: Type.Literal(DispositionAction.JogPump), pulses: Type.Integer({ ...Steps, not: { const: 0 } }), speed_raw: PositiveInteger,
    clearance_confirmed: Type.Literal(true) },
  { ...original, action: Type.Literal(DispositionAction.ConfirmTop) },
] as const;
const identity = { service_instance_id: Uuid, request_id: Uuid };
const http = <T extends TProperties>(properties: T) => Type.Object({ ...identity, ...properties }, closed);
export const DispositionHttpSchema = Type.Union([http(fields[0]), http(fields[1]), http(fields[2]), http(fields[3]), http(fields[4])]);
type Body<T> = T extends object ? Omit<T, keyof typeof identity> : never;
export type DispositionInput = Body<Static<typeof DispositionHttpSchema>>;
export const EmptyLimitSchema = Type.Object({ lower_revision: NonNegativeInteger, reference_request_id: Uuid, upper: Steps, lower: Steps, board_steps: Steps,
  profile_hash: Sha256, request_id: Uuid }, closed);
export type EmptyLimit = Static<typeof EmptyLimitSchema>;
export const CalibrationCaseSchema = Type.Object({ original_request_id: Uuid, active_request_id: Type.Union([Uuid, Type.Null()]), operation_ids: Type.Array(Uuid, { minItems: 1, uniqueItems: true }),
  stage: Type.Enum(RecoveryStage), steps: Type.Array(Type.Enum(RebuildStep), { minItems: 1, uniqueItems: true }),
  completed: Type.Array(Type.Object({ step: Type.Enum(RebuildStep), request_id: Uuid }, closed)), observation: Type.Union([Type.Object(observation, closed), Type.Null()]),
  revision: NonNegativeInteger, executed_steps: Type.Null() }, closed);
export type CalibrationCase = Static<typeof CalibrationCaseSchema>;
export const FieldDispositionViewSchema = Type.Object({ lower: Steps, upper: Steps, lower_confirmed: Type.Boolean(), at_lower: Type.Boolean(),
  readback_error: Type.Union([Type.String(), Type.Null()]), profile_hash: Sha256, upper_reference_id: Type.Union([Uuid, Type.Null()]), board_steps: Type.Union([Steps, Type.Null()]), outlet_ready: Type.Boolean(),
  empty_registered: Type.Boolean(), current_case: Type.Union([CalibrationCaseSchema, Type.Null()]) }, closed);
export type FieldDispositionView = Static<typeof FieldDispositionViewSchema>;
export enum CalibrationEvidenceKind { EmptyLimit = "empty_limit", Incident = "incident", RecoveredPump = "recovered_pump" }
const common = { device_id: Uuid, request_id: Uuid, generation: Uuid };
export const CalibrationEvidenceSchema = Type.Union([
  Type.Object({ ...common, kind: Type.Literal(CalibrationEvidenceKind.EmptyLimit), limit: EmptyLimitSchema }, closed),
  Type.Object({ ...common, kind: Type.Literal(CalibrationEvidenceKind.RecoveredPump), operation_id: Uuid }, closed),
  Type.Object({ ...common, kind: Type.Literal(CalibrationEvidenceKind.Incident), incident: CalibrationCaseSchema }, closed),
]);
export type CalibrationEvidence = Static<typeof CalibrationEvidenceSchema>;
const correlation = Type.Object({ purpose: Type.Literal(ClientPurpose.Management), request_id: Uuid }, closed);
const reviewRecord = <T extends TProperties>(payload: TObject<T>) =>
  Type.Object({ ...createJournalRecordSchema(JournalEventType.CalibrationReviewed, payload).properties, correlation }, closed);
const [limit, recovered, incident] = CalibrationEvidenceSchema.anyOf;
export const CalibrationEvidenceRecordSchema = Type.Union([reviewRecord(limit), reviewRecord(recovered), reviewRecord(incident)]);
