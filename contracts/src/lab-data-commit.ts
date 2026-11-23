import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { ClientPurpose, NonNegativeInteger, Sha256, Uuid } from "./common.js";
import { createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { LabChangeResultSchema, LabChangesInputSchema, LabChangesPreviewSchema } from "./lab-data-changes.js";

const strict = { additionalProperties: false } as const;
export enum LabDataWriteOperation { Commit = "lab_data.changes.commit", Export = "lab_data.export" }
export const LabChangesHttpSchema = Type.Object({ ...LabChangesInputSchema.properties, service_instance_id: Uuid, request_id: Uuid }, strict);
const correlation = Type.Object({ purpose: Type.Union([Type.Literal(ClientPurpose.Mcp), Type.Literal(ClientPurpose.Management)]), request_id: Uuid }, strict);
const baseline = { base_hash: Sha256, layout_base_hash: Type.Optional(Sha256), inventory_base_hash: Type.Optional(Sha256) };
const payload = Type.Object({ ...baseline, ...LabChangesPreviewSchema.properties,
  ...Type.Pick(LabChangesInputSchema, ["reason", "authorization_source"]).properties }, strict);
export const LabCommitDraftSchema = Type.Object({ event_type: Type.Literal(JournalEventType.LabDataCommitted), correlation, payload }, strict);
export const LabCommitRecordSchema = Type.Object({ ...createJournalRecordSchema(JournalEventType.LabDataCommitted, payload).properties, correlation }, strict);
export const LabCheckpointRowSchema = Type.Object({ ...baseline, initial_version: NonNegativeInteger, change: LabChangeResultSchema }, strict);
export type LabCommitDraft = Static<typeof LabCommitDraftSchema>;
export type LabCheckpointRow = Static<typeof LabCheckpointRowSchema>;
export type LabChangesHttp = Static<typeof LabChangesHttpSchema>;
