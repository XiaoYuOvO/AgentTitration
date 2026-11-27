import { Type, type Static } from "@sinclair/typebox";
import { ClientPurpose, PositiveInteger, Uuid, type DeepReadonly } from "./common.js";
import { createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { ReconciliationObservationSchema, ReconciliationCaseSchema } from "./reconciliation-query.js";

export enum ReconciliationOperation { Submit = "reconciliation.submit", RefreshEvidence = "reconciliation.refresh_evidence" }
const fields = {
  expected_reconciliation_version: PositiveInteger,
  expected_device_state_version: PositiveInteger,
  expected_task_version: Type.Optional(PositiveInteger),
  finalize: Type.Optional(Type.Literal(true)),
  system_state_event_id: Type.Optional(Uuid),
  observations: Type.Array(ReconciliationObservationSchema),
  reason: Type.String({ minLength: 1, maxLength: 512 }),
  authorization_source: Type.String({ minLength: 1, maxLength: 256 }),
};
const finalizeFlag = { type: "object", properties: { finalize: { const: true } }, required: ["finalize"] };
const refreshFlag = { type: "object", properties: { refresh_evidence: { const: true } }, required: ["refresh_evidence"] };
const nonemptyObservations = { type: "object", properties: { observations: { type: "array", minItems: 1 } } };
export const reconciliationSubmissionOptions = {
  additionalProperties: false,
  if: refreshFlag,
  then: { type: "object", not: finalizeFlag, properties: { observations: { type: "array", maxItems: 0 } } },
  else: { if: finalizeFlag, else: nonemptyObservations },
};
const requestFields = { ...fields, refresh_evidence: Type.Optional(Type.Literal(true)), confirm_stop: Type.Optional(Type.Literal(true)) };
export const ReconciliationSubmitInputSchema = Type.Object({ reconciliation_id: Uuid, ...requestFields }, reconciliationSubmissionOptions);
export const ReconciliationSubmitHttpSchema = Type.Object({ ...requestFields, service_instance_id: Uuid, request_id: Uuid }, reconciliationSubmissionOptions);
const correlation = Type.Object({ purpose: Type.Union([Type.Literal(ClientPurpose.Mcp), Type.Literal(ClientPurpose.Management)]), request_id: Uuid },
  { additionalProperties: false });
const recorded = Type.Object({ reconciliation_id: Uuid, ...fields }, {
  additionalProperties: false, if: finalizeFlag, else: nonemptyObservations,
});
export const ReconciliationSubmitDraftSchema = Type.Object({ event_type: Type.Literal(JournalEventType.ReconciliationCommitted),
  correlation, payload: recorded }, { additionalProperties: false });
const envelope = createJournalRecordSchema(JournalEventType.ReconciliationCommitted, recorded);
export const ReconciliationSubmitRecordSchema = Type.Object({ ...envelope.properties, correlation }, { additionalProperties: false });
export const ReconciliationSubmittedSchema = Type.Pick(ReconciliationCaseSchema,
  ["reconciliation_id", "version", "status", "device_state_version", "remaining_items", "system_state_event_id"], { additionalProperties: false });
export type ReconciliationSubmitInput = DeepReadonly<Static<typeof ReconciliationSubmitInputSchema>>;
export type ReconciliationSubmitHttp = Static<typeof ReconciliationSubmitHttpSchema>;
export type ReconciliationSubmitDraft = DeepReadonly<Static<typeof ReconciliationSubmitDraftSchema>>;
export type ReconciliationSubmitted = DeepReadonly<Static<typeof ReconciliationSubmittedSchema>>;
