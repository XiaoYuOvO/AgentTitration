import { Type, type Static } from "@sinclair/typebox";
import { ClientPurpose, PositiveInteger, Uuid, type DeepReadonly } from "./common.js";
import { createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { HistoricalEffectObservationSchema, ReconciliationCaseSchema } from "./reconciliation-query.js";

export enum ReconciliationOperation { Submit = "reconciliation.submit" }
const fields = {
  expected_reconciliation_version: PositiveInteger,
  expected_device_state_version: PositiveInteger,
  expected_task_version: Type.Optional(PositiveInteger),
  finalize: Type.Optional(Type.Literal(true)),
  observations: Type.Array(HistoricalEffectObservationSchema),
  reason: Type.String({ minLength: 1, maxLength: 512 }),
  authorization_source: Type.String({ minLength: 1, maxLength: 256 }),
};
export const reconciliationSubmissionOptions = {
  additionalProperties: false,
  if: { type: "object", properties: { finalize: { const: true } }, required: ["finalize"] },
  then: { type: "object", properties: { observations: { type: "array", maxItems: 0 } } },
  else: { type: "object", properties: { observations: { type: "array", minItems: 1 } } },
};
export const ReconciliationSubmitInputSchema = Type.Object({ reconciliation_id: Uuid, ...fields }, reconciliationSubmissionOptions);
export const ReconciliationSubmitHttpSchema = Type.Object({ ...fields, service_instance_id: Uuid, request_id: Uuid }, reconciliationSubmissionOptions);
const correlation = Type.Object({ purpose: Type.Union([Type.Literal(ClientPurpose.Mcp), Type.Literal(ClientPurpose.Management)]), request_id: Uuid },
  { additionalProperties: false });
export const ReconciliationSubmitDraftSchema = Type.Object({ event_type: Type.Literal(JournalEventType.ReconciliationCommitted),
  correlation, payload: ReconciliationSubmitInputSchema }, { additionalProperties: false });
const envelope = createJournalRecordSchema(JournalEventType.ReconciliationCommitted, ReconciliationSubmitInputSchema);
export const ReconciliationSubmitRecordSchema = Type.Object({ ...envelope.properties, correlation }, { additionalProperties: false });
export const ReconciliationSubmittedSchema = Type.Pick(ReconciliationCaseSchema,
  ["reconciliation_id", "version", "status", "device_state_version", "remaining_items"], { additionalProperties: false });
export type ReconciliationSubmitInput = DeepReadonly<Static<typeof ReconciliationSubmitInputSchema>>;
export type ReconciliationSubmitHttp = Static<typeof ReconciliationSubmitHttpSchema>;
export type ReconciliationSubmitDraft = DeepReadonly<Static<typeof ReconciliationSubmitDraftSchema>>;
export type ReconciliationSubmitted = DeepReadonly<Static<typeof ReconciliationSubmittedSchema>>;
