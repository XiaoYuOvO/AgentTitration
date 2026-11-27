import { Type, type Static, type TSchema } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Sha256, Uuid } from "./common.js";
import { NativeOperation, PumpSchema, Steps } from "./device.js";
import { Effect, EvidenceBasis, ResultPresence, StopState, TerminalCode } from "./device-results.js";
import { ObservationKind, WriteOutcome } from "./journal.js";
import { PumpContextErrorCode, TitrationSegmentErrorCode } from "./segment-validation.js";

export enum DiagnosticView { Records = "records", Metrics = "metrics" }
export enum DiagnosticEvidenceKind { SendIntent = "send_intent", Registered = "protocol_registered", Observation = "device_observation" }
const nullable = <S extends TSchema>(schema: S) => Type.Union([schema, Type.Null()]);
const closed = { additionalProperties: false } as const;
const metrics = {
  storage_epoch: PositiveInteger, unpersisted_records: NonNegativeInteger, unpersisted_bytes: NonNegativeInteger, dropped_records: NonNegativeInteger,
};
const boundary = Type.Object({ event_id: Uuid, record_seq: PositiveInteger, record_hash: Sha256, segment_id: Uuid, storage_epoch: PositiveInteger }, closed);
const fault = Type.Object({ code: Type.String({ maxLength: 128 }), phase: nullable(Type.String({ maxLength: 64 })),
  validation_code: Type.Optional(Type.Union([Type.Enum(PumpContextErrorCode), Type.Enum(TitrationSegmentErrorCode)])),
  write_outcome: nullable(Type.Enum(WriteOutcome)), attempted_event_id: nullable(Uuid), last_durable_boundary: nullable(boundary) }, closed);
const resultHead = { effect: Type.Enum(Effect), basis: Type.Enum(EvidenceBasis) };
const moveCounts = { requested_steps: Steps, sent_steps: nullable(Steps), board_delta: nullable(Steps) };
const targetReceipt = Type.Object({ result_code: Type.Union([Type.Enum(TerminalCode), Type.Literal(ResultPresence.None)]),
  ...resultHead, counts: Type.Optional(Type.Object(moveCounts, closed)) }, closed);
const evidence = Type.Object({ kind: Type.Enum(DiagnosticEvidenceKind), operation_id: nullable(Uuid), pico_request_id: nullable(PositiveInteger),
  communication_generation: nullable(Uuid), operation: nullable(Type.Enum(NativeOperation)), observation_kind: nullable(Type.Enum(ObservationKind)),
  result_code: nullable(Type.Enum(TerminalCode)), target_id: nullable(NonNegativeInteger),
  b1_stop_state: nullable(Type.Enum(StopState)), b2_stop_state: nullable(Type.Enum(StopState)), persisted: Type.Literal(false),
  pump: Type.Optional(PumpSchema), requested_steps: Type.Optional(Steps), sent_steps: Type.Optional(nullable(Steps)),
  board_delta: Type.Optional(nullable(Steps)), executed_steps: Type.Optional(nullable(Steps)), effect: Type.Optional(resultHead.effect),
  basis: Type.Optional(resultHead.basis), target_receipt: Type.Optional(targetReceipt) }, closed);
export const StorageDiagnosticQuerySchema = Type.Object({ view: Type.Optional(Type.Enum(DiagnosticView)) }, closed);
export const StorageDiagnosticSchema = Type.Union([
  Type.Object({ view: Type.Literal(DiagnosticView.Records), ...metrics, fault: nullable(fault), records: Type.Array(evidence, { maxItems: 128 }) }, closed),
  Type.Object({ view: Type.Literal(DiagnosticView.Metrics), ...metrics }, closed),
]);
export type StorageDiagnosticQuery = Static<typeof StorageDiagnosticQuerySchema>;
export type StorageDiagnostic = Static<typeof StorageDiagnosticSchema>;
export type DiagnosticEvidence = Static<typeof evidence>;
